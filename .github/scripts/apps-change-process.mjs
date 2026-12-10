// Runs the MCP Apps change process described in process/README.md.
//
// .github/workflows/apps-change-process.yml calls run() through
// actions/github-script. The bot reads and writes PR metadata through the
// GitHub API only. It never checks out or runs code from a pull request.

export const PROCESS_URL =
  "https://github.com/modelcontextprotocol/ext-apps/blob/main/process/README.md";
export const CHARTER_URL =
  "https://raw.githubusercontent.com/modelcontextprotocol/modelcontextprotocol/main/docs/community/working-groups/apps.mdx";

export const STATUS_CONTEXT = "Apps change process";
export const REVIEW_DAYS = { minor: 5, significant: 10 };
export const DORMANT_DAYS = 180;

export const LABELS = {
  minor: {
    name: "spec: minor",
    color: "0e8a16",
    description: "Minor spec change",
  },
  significant: {
    name: "spec: significant",
    color: "d93f0b",
    description: "Significant spec change. The PR description is its proposal.",
  },
  sponsorNeeded: {
    name: "sponsor-needed",
    color: "fbca04",
    description: "Significant change that needs a sponsor",
  },
  lastCall: {
    name: "last-call",
    color: "5319e7",
    description: "The review deadline is running",
  },
  blocked: {
    name: "blocked",
    color: "b60205",
    description: "A WG Member blocked this change",
  },
};

const BOT = "github-actions[bot]";
const STICKY = "<!-- apps-change-process -->";
const STATE_RE = /<!-- apps-change-process-state: ([A-Za-z0-9+/=]+) -->/g;
const DAY = 24 * 60 * 60 * 1000;
const SIDES = ["host", "server"];
// What a spec PR must fill in, by its name in the PR template.
const FIELDS = [
  ["motivation", "Motivation and Context"],
  ["breakingChanges", "Breaking Changes"],
  ["security", "Security Implications"],
];
const COMMITTED = new Set(["shipped", "implementing", "intends to ship"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REVISION_RE = /^specification\/(?:stable\/apps\/)?(\d{4}-\d{2}-\d{2})\//;
const REVISION_PARENTS = ["specification", "specification/stable/apps"];

const COMMANDS_HELP = `<details><summary>Commands</summary>

| Command | Who | What it does |
| --- | --- | --- |
| \`/sponsor\` | A WG Member | Sponsors this change |
| \`/significant\` | A WG Member | Treats this change as significant |
| \`/minor\` | An Extension Maintainer | Undoes \`/significant\` |
| \`/last-call [YYYY-MM-DD]\` | The sponsor or an Extension Maintainer. For a minor change without a sponsor, also the author. | Starts the review |
| \`/block <reason>\` | A WG Member | Blocks the change. Say what would fix it. |
| \`/unblock [@user]\` | Whoever blocked, or an Extension Maintainer after a WG vote | Lifts a block |

</details>`;

// ---------------------------------------------------------------------------
// Parsing. These functions are pure, so the tests call them directly.
// ---------------------------------------------------------------------------

// Removes HTML comments. It repeats until nothing changes, so input like
// "<!<!---->--" can't leave a comment opener behind. An unclosed comment runs
// to the end of the text, as it does on GitHub.
export function stripComments(text) {
  let value = String(text ?? "");
  let previous;
  do {
    previous = value;
    value = value.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  } while (value !== previous);
  return value;
}

/** The text under a heading, up to the next heading of the same or a higher level. */
export function sectionOf(text, heading) {
  let level = 0;
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const match = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
    if (level) {
      if (match && match[1].length <= level) break;
      out.push(line);
    } else if (match && match[2].toLowerCase() === heading.toLowerCase()) {
      level = match[1].length;
    }
  }
  return level ? out.join("\n") : null;
}

/** The value of a `**Label:** value` field. The value can run over several lines. */
export function fieldOf(text, label) {
  const lines = String(text ?? "").split(/\r?\n/);
  const prefix = `**${label}:**`;
  const start = lines.findIndex((line) => line.trim().startsWith(prefix));
  if (start === -1) return "";
  const out = [lines[start].trim().slice(prefix.length)];
  for (const line of lines.slice(start + 1)) {
    if (
      /^\s*\*\*[^*]+:\*\*/.test(line) ||
      /^#{1,6}\s/.test(line) ||
      /^\s*[-*] \[[ xX]\]/.test(line)
    ) {
      break;
    }
    out.push(line);
  }
  return out.join("\n").trim();
}

export function isChecked(text, label) {
  const pattern = new RegExp(
    `^\\s*[-*] \\[([ xX])\\] ${escapeRegExp(label)}\\b`,
    "m",
  );
  const match = pattern.exec(String(text ?? ""));
  return Boolean(match && match[1] !== " ");
}

export function parsePositions(text) {
  const rows = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length < 4) continue;
    const [name, side, position, link] = cells;
    if (!name || /^:?-+:?$/.test(name) || name.toLowerCase() === "implementer")
      continue;
    rows.push({
      name,
      side: side.toLowerCase(),
      position: position.toLowerCase(),
      link,
    });
  }
  return rows;
}

/** Counts distinct implementers on one side. A row without a link doesn't count. */
export function tally(rows, side) {
  const committed = new Set();
  const shipped = new Set();
  for (const row of rows ?? []) {
    if (!row.side.startsWith(side) || !/https?:\/\//.test(row.link)) continue;
    const key = row.name.toLowerCase();
    if (COMMITTED.has(row.position)) committed.add(key);
    if (row.position === "shipped") shipped.add(key);
  }
  return { committed: committed.size, shipped: shipped.size };
}

export function handleOf(text) {
  const match = /@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/.exec(String(text ?? ""));
  return match ? match[1].toLowerCase() : null;
}

/** A link to a PR, as a URL or, within this repository, as #123. */
export function prRef(text, owner, repo) {
  const value = String(text ?? "");
  const url = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/.exec(
    value,
  );
  if (url) return { owner: url[1], repo: url[2], number: Number(url[3]) };
  const short = /(?:^|[\s(])#(\d+)\b/.exec(value);
  return short && owner ? { owner, repo, number: Number(short[1]) } : null;
}

/** Whether `text`, written in repository `from`, links to PR `to`. */
export function linksTo(text, to, from) {
  const value = String(text ?? "");
  const url = new RegExp(
    `github\\.com/${escapeRegExp(to.owner)}/${escapeRegExp(to.repo)}/(?:pull|issues)/${to.number}(?!\\d)`,
    "i",
  );
  if (url.test(value)) return true;
  return (
    sameRepo(to, from) &&
    new RegExp(`(?:^|[^\\w&/])#${to.number}(?!\\d)`).test(value)
  );
}

export function parseTemplate(body, { owner, repo } = {}) {
  const text = stripComments(body);
  const spec = sectionOf(text, "Spec change");
  if (spec === null) return { hasSpecSection: false };
  const significant = sectionOf(text, "Significant change") ?? "";
  const template = {
    hasSpecSection: true,
    editorial: isChecked(spec, "Editorial only"),
    significant: isChecked(spec, "Significant"),
    sides: Object.fromEntries(
      SIDES.map((side) => [side, isChecked(spec, capitalize(side))]),
    ),
    motivation: (sectionOf(text, "Motivation and Context") ?? "").trim(),
    breakingChanges: (sectionOf(text, "Breaking Changes") ?? "").trim(),
    security: fieldOf(spec, "Security Implications"),
    sdkPr: prRef(fieldOf(spec, "Reference Implementation"), owner, repo),
    positions: parsePositions(sectionOf(spec, "Implementer positions")),
    rationale: (sectionOf(significant, "Rationale") ?? "").trim(),
  };
  return template;
}

/** Which spec files a PR touches, and whether it adds or edits a revision. */
export function classifyFiles(files, published = new Set()) {
  let spec = false;
  const edited = new Set();
  const added = new Set();
  for (const file of files) {
    const names = [file.filename, file.previous_filename].filter(Boolean);
    const dates = names.map((name) => REVISION_RE.exec(name)?.[1]);
    // Moving a published revision without changing it isn't an edit.
    const move =
      file.status === "renamed" && !file.changes && dates[0] === dates[1];
    names.forEach((name, i) => {
      if (!name.startsWith("specification/")) return;
      spec = true;
      if (!dates[i]) return;
      if (!published.has(dates[i])) added.add(dates[i]);
      else if (!move) edited.add(name);
    });
  }
  return {
    spec,
    published: [...edited].sort(),
    newRevision: [...added].sort().at(-1) ?? null,
  };
}

/** GitHub handles from the "Membership" table of the WG charter. */
export function parseCharterMembers(mdx) {
  const section = sectionOf(mdx, "Membership");
  if (!section) return null;
  const members = new Set();
  for (const match of section.matchAll(/github\.com\/([A-Za-z0-9-]+)/g)) {
    members.add(match[1].toLowerCase());
  }
  return members.size ? members : null;
}

export function parseMaintainers(markdown) {
  const handles = new Set();
  const pattern = /(?:github\.com\/|(?<![\w.])@)([A-Za-z0-9-]+)/g;
  for (const match of String(markdown ?? "").matchAll(pattern)) {
    handles.add(match[1].toLowerCase());
  }
  return handles;
}

export function parseCommand(body) {
  const lines = String(body ?? "")
    .trim()
    .split(/\r?\n/);
  const match =
    /^\/(sponsor|last-call|block|unblock|significant|minor)(?:\s+(.*))?$/i.exec(
      lines[0].trim(),
    );
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    arg: (match[2] ?? "").trim(),
    rest: lines.slice(1).join("\n").trim(),
  };
}

// ---------------------------------------------------------------------------
// State. It lives in the bot's status comment, base64-encoded so that user
// text such as a block reason can't change it. Only the bot can edit that
// comment, and the bot escapes user text it renders there.
// ---------------------------------------------------------------------------

export function newState() {
  return {
    v: 1,
    sponsor: null,
    forceSignificant: false,
    lastCall: null,
    blockers: [],
    log: [],
    endNotice: null,
    changeNotice: null,
    outcomePosted: false,
  };
}

export function readState(body) {
  const match = [...String(body ?? "").matchAll(STATE_RE)].at(-1);
  if (!match) return newState();
  try {
    const json = Buffer.from(match[1], "base64").toString("utf8");
    return { ...newState(), ...JSON.parse(json) };
  } catch {
    return newState();
  }
}

export function stateComment(state) {
  const encoded = Buffer.from(JSON.stringify(state)).toString("base64");
  return `<!-- apps-change-process-state: ${encoded} -->`;
}

function log(state, type, user, now, url) {
  state.log = [...state.log, { type, user, at: now.toISOString(), url }].slice(
    -50,
  );
}

// ---------------------------------------------------------------------------
// Evaluation: what a spec PR still needs, and what its status check says.
// ---------------------------------------------------------------------------

export function evaluate({ files, template, state, now }) {
  const base = { checks: [], labels: new Set(), phase: "none" };
  if (!files.spec) {
    return { ...base, kind: "none", status: success("Not a spec change") };
  }
  const editorial =
    template.hasSpecSection && template.editorial && !state.forceSignificant;
  if (files.published.length && !editorial) {
    return {
      ...base,
      kind: "published",
      status: {
        state: "failure",
        description: "Changes a published revision. Only editorial fixes can.",
      },
    };
  }
  if (files.newRevision) {
    return {
      ...base,
      kind: "revision",
      revision: files.newRevision,
      status: success(`Revision ${files.newRevision}: needs approval`),
    };
  }
  if (!template.hasSpecSection) {
    return {
      ...base,
      kind: "unknown",
      status: {
        state: "pending",
        description: 'Fill in "Spec change" in the PR description',
      },
    };
  }
  if (editorial) {
    return {
      ...base,
      kind: "editorial",
      status: success("Editorial: needs approval"),
    };
  }

  const kind =
    template.significant || state.forceSignificant ? "significant" : "minor";
  const labels = new Set([LABELS[kind].name]);
  const checks = [];
  const check = (ok, label, detail = "") =>
    checks.push({ ok: Boolean(ok), label, detail });

  const sides = SIDES.filter((side) => template.sides[side]);
  check(
    sides.length,
    "Sides",
    sides.map(capitalize).join(" and ") || "check Host, Server or both",
  );
  for (const [key, label] of FIELDS) check(template[key], label);
  check(
    template.sdkPr,
    "Reference Implementation",
    template.sdkPr
      ? refName(template.sdkPr)
      : "link the SDK or `basic-host` PR",
  );
  for (const side of sides) {
    const { committed } = tally(template.positions, side);
    check(
      committed >= 2,
      `${capitalize(side)} implementers`,
      `${committed} of 2 intend to ship`,
    );
  }
  if (kind === "significant") {
    check(
      state.sponsor,
      "Sponsor",
      state.sponsor
        ? userLink(state.sponsor)
        : "a WG Member comments `/sponsor`",
    );
    if (!state.sponsor) labels.add(LABELS.sponsorNeeded.name);
    check(template.rationale, "Rationale");
  } else if (state.sponsor) {
    check(true, "Sponsor", userLink(state.sponsor));
  }

  const missing = checks.filter((c) => !c.ok).map((c) => c.label);
  const blockers = state.blockers ?? [];
  const deadline = state.lastCall ? new Date(state.lastCall.deadline) : null;
  const running = Boolean(deadline && now < deadline);
  if (blockers.length) labels.add(LABELS.blocked.name);
  if (running) labels.add(LABELS.lastCall.name);

  let phase;
  let status;
  if (blockers.length) {
    phase = "blocked";
    status = {
      state: "failure",
      description: `Blocked by ${blockers.map((b) => b.user).join(", ")}`,
    };
  } else if (missing.length) {
    phase = "preparing";
    status = {
      state: "pending",
      description: `Missing: ${missing.join(", ")}`,
    };
  } else if (!deadline) {
    phase = "ready";
    status = { state: "pending", description: "Ready for /last-call" };
  } else if (running) {
    phase = "last-call";
    status = {
      state: "pending",
      description: `Last call ends ${formatDate(deadline)}`,
    };
  } else {
    phase = "passed";
    status = success("Last call ended with no blocks");
  }
  return { kind, checks, labels, phase, status, deadline };
}

export function renderSticky(result, state) {
  const lines = [STICKY, "### Apps change process", ""];
  switch (result.kind) {
    case "none":
      lines.push("This PR no longer changes `specification/`.");
      break;
    case "unknown":
      lines.push(
        'This PR changes `specification/`. Fill in the "Spec change" section of the PR template.',
      );
      break;
    case "published":
      lines.push(
        'This PR changes a published revision. A published revision only takes editorial fixes. If this is one, check "Editorial only" in the PR description.',
      );
      break;
    case "editorial":
      lines.push(
        "Editorial spec change. It needs an Extension Maintainer's approval, nothing else.",
      );
      break;
    case "revision":
      lines.push(
        `**Revision ${result.revision}.** It needs an Extension Maintainer's approval.`,
        "",
        result.report ?? "There's no earlier revision to compare with.",
      );
      break;
    default:
      lines.push(
        `**${capitalize(result.kind)} spec change.** [How the process works](${PROCESS_URL})`,
        "",
        ...result.checks.map(
          (c) =>
            `- ${c.ok ? "✅" : "⬜"} ${c.label}${c.detail ? `: ${c.detail}` : ""}`,
        ),
        "",
        phaseText(result, state),
      );
  }
  if (!["none", "revision"].includes(result.kind)) {
    lines.push("", COMMANDS_HELP);
  }
  lines.push("", stateComment(state));
  return lines.join("\n");
}

function phaseText(result, state) {
  const starter =
    result.kind === "significant"
      ? "the sponsor"
      : "the sponsor, or the author if there's no sponsor,";
  switch (result.phase) {
    case "blocked":
      return [
        "**Blocked.**",
        "",
        ...state.blockers.map(
          (b) =>
            `- ${userLink(b.user)} ([comment](${b.url})): ${inline(b.reason)}`,
        ),
        "",
        "Whoever blocked can lift it with `/unblock`. If they don't, the WG votes. An Extension Maintainer records a passing vote with `/unblock @user`.",
      ].join("\n");
    case "preparing":
      return `When everything above is ✅, ${starter} comments \`/last-call\`.`;
    case "ready":
      return `**Ready.** To start the ${REVIEW_DAYS[result.kind]}-day review, ${starter} comments \`/last-call\`.`;
    case "last-call":
      return `**Last call** ends **${formatDate(result.deadline)}**. Any WG Member can block it with \`/block <reason>\`.`;
    case "passed":
      return "**Last call ended** with no blocks. An Extension Maintainer can approve and merge.";
    default:
      return "";
  }
}

/** Readiness criterion 1: each side that builds it has shipped it. */
export function shippedOnEachSide(template) {
  const sides = SIDES.filter((side) => template.sides?.[side]);
  const perSide = Object.fromEntries(
    sides.map((side) => [side, tally(template.positions, side)]),
  );
  return {
    perSide,
    shipped: sides.length > 0 && sides.every((side) => perSide[side].shipped),
  };
}

export function renderReport(since, rows) {
  const side = (row, name) => {
    const counts = row.perSide[name];
    return counts ? `${counts.shipped} shipped` : "";
  };
  const sdk = (row) =>
    row.sdkPr
      ? `${refName(row.sdkPr)} ${row.sdkMerged ? "merged" : "not merged"}`
      : "none";
  const lines = [`#### Spec changes merged since ${since}`, ""];
  if (!rows.length) {
    lines.push(
      "No minor or significant spec changes were merged in that time.",
    );
  } else {
    lines.push(
      "| PR | Kind | Host | Server | SDK PR | Ready |",
      "| --- | --- | --- | --- | --- | --- |",
      ...rows.map(
        (row) =>
          `| [#${row.number}](${row.url}) ${cell(row.title)} | ${row.kind} | ${side(row, "host")} | ${side(row, "server")} | ${sdk(row)} | ${row.ready ? "✅" : "⬜ at risk"} |`,
      ),
    );
  }
  lines.push(
    "",
    "✅ means each side that builds it has shipped it, and its SDK PR has merged. Check the rest by hand: the SDK change is released, a test covers it, the threat model covers it, and nobody blocks it. Changes that missed an earlier release aren't listed.",
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Entry point and event handlers.
// ---------------------------------------------------------------------------

export async function run({ github, context, core, now = new Date() }) {
  const ctx = {
    github,
    core,
    owner: context.repo.owner,
    repo: context.repo.repo,
    now,
    cache: new Map(),
    labelsReady: new Set(),
    guardWrites: false,
  };
  switch (context.eventName) {
    case "pull_request_target":
      return onPullRequest(ctx, context.payload);
    case "issue_comment":
      return onComment(ctx, context.payload);
    case "schedule":
      return sweep(ctx, { closeDormant: true });
    case "workflow_dispatch":
      return onDispatch(ctx, context.payload.inputs ?? {});
    default:
      core.info(`Ignoring the ${context.eventName} event`);
  }
}

async function onPullRequest(ctx, payload) {
  const loaded = await loadPr(ctx, payload.pull_request.number);
  const { pr, state } = loaded;
  const running = state.lastCall && ctx.now < new Date(state.lastCall.deadline);
  const changed =
    payload.action === "synchronize" ||
    (payload.action === "edited" && payload.changes?.body);
  if (running && changed && state.changeNotice !== state.lastCall.deadline) {
    await comment(
      ctx,
      pr.number,
      "This PR changed during last call. If the change is material, the sponsor MUST restart the review with `/last-call`.",
    );
    state.changeNotice = state.lastCall.deadline;
  }
  const result = await evaluatePr(ctx, loaded);
  if (
    payload.action === "closed" &&
    pr.merged &&
    ["minor", "significant"].includes(result.kind) &&
    !state.outcomePosted
  ) {
    await postOutcome(ctx, loaded, result);
    state.outcomePosted = true;
  }
  await publish(ctx, loaded, result);
}

async function onComment(ctx, payload) {
  if (!payload.issue?.pull_request || payload.comment.user.type === "Bot") {
    return;
  }
  const command = parseCommand(payload.comment.body);
  if (!command) return;
  const user = payload.comment.user.login.toLowerCase();
  const loaded = await loadPr(ctx, payload.issue.number);
  const respond = async (ok, message) => {
    await ctx.github.rest.reactions.createForIssueComment({
      owner: ctx.owner,
      repo: ctx.repo,
      comment_id: payload.comment.id,
      content: ok ? "+1" : "confused",
    });
    if (message) {
      await comment(
        ctx,
        loaded.pr.number,
        `@${payload.comment.user.login} ${message}`,
      );
    }
  };
  if (loaded.pr.state !== "open") return respond(false, "This PR is closed.");
  if (!loaded.files.spec) {
    return respond(
      false,
      "This PR doesn't change `specification/`, so the change process doesn't apply.",
    );
  }
  const error = await COMMANDS[command.name](ctx, {
    ...loaded,
    user,
    command,
    comment: payload.comment,
  });
  if (error) return respond(false, error);
  await respond(true);
  await publish(ctx, loaded, await evaluatePr(ctx, loaded));
}

const NO_LAST_CALL = {
  unknown: 'Fill in the "Spec change" section of the PR template first.',
  published: "This PR changes a published revision. Only editorial fixes can.",
  editorial: "Editorial changes don't need a last call.",
  revision: "Revision PRs don't need a last call.",
};

const COMMANDS = {
  async sponsor(ctx, { state, user, comment: source }) {
    const error = await requireMember(ctx, user, "sponsor a change");
    if (error) return error;
    state.sponsor = user;
    log(state, "sponsor", user, ctx.now, source.html_url);
  },

  async significant(ctx, { state, user, comment: source }) {
    const members = await wgMembers(ctx);
    const allowed =
      members?.has(user) || (await isExtensionMaintainer(ctx, user));
    if (!allowed) {
      return "Only WG Members can mark a change as significant. You can still ask for a proposal in a comment.";
    }
    state.forceSignificant = true;
    log(state, "significant", user, ctx.now, source.html_url);
  },

  async minor(ctx, { state, user, comment: source }) {
    if (!(await isExtensionMaintainer(ctx, user))) {
      return "Only an Extension Maintainer can settle whether a change is minor.";
    }
    state.forceSignificant = false;
    log(state, "minor", user, ctx.now, source.html_url);
  },

  async "last-call"(ctx, loaded) {
    const { pr, state, user, command, comment: source } = loaded;
    const result = await evaluatePr(ctx, loaded, { report: false });
    if (NO_LAST_CALL[result.kind]) return NO_LAST_CALL[result.kind];
    if (state.blockers.length) {
      return "This change is blocked. The block has to be lifted first.";
    }
    const missing = result.checks.filter((c) => !c.ok).map((c) => c.label);
    if (missing.length) {
      return `Last call can't start yet. Missing: ${missing.join(", ")}.`;
    }
    const allowed =
      user === state.sponsor ||
      (result.kind === "minor" &&
        !state.sponsor &&
        user === pr.user.login.toLowerCase()) ||
      (await isExtensionMaintainer(ctx, user));
    if (!allowed) {
      return result.kind === "significant"
        ? "Only the sponsor or an Extension Maintainer can start last call."
        : "Only the sponsor, an Extension Maintainer, or the author if there's no sponsor, can start last call.";
    }
    const sdkError = await checkSdkPr(ctx, result.template.sdkPr, pr);
    if (sdkError) return sdkError;

    const days = REVIEW_DAYS[result.kind];
    const earliest = new Date(ctx.now.getTime() + days * DAY);
    let deadline = earliest;
    if (command.arg) {
      if (!DATE_RE.test(command.arg)) {
        return "Use `/last-call`, or `/last-call YYYY-MM-DD` for a later deadline.";
      }
      deadline = new Date(`${command.arg}T23:59:59Z`);
      if (Number.isNaN(deadline.getTime()) || deadline < earliest) {
        return `The deadline must be at least ${days} days away, so ${formatDate(earliest)} or later.`;
      }
    }
    const restarted = Boolean(state.lastCall);
    state.lastCall = {
      start: ctx.now.toISOString(),
      deadline: deadline.toISOString(),
      by: user,
    };
    state.endNotice = null;
    state.changeNotice = null;
    log(state, "last-call", user, ctx.now, source.html_url);
    await comment(
      ctx,
      pr.number,
      [
        `**Last call${restarted ? ", restarted" : ""}.** The review of this ${result.kind} change ends **${formatDate(deadline)}**.`,
        "",
        "Any WG Member can block it with `/block <reason>`. A block MUST suggest an alternative or say what would fix the problem.",
      ].join("\n"),
    );
    if (result.kind === "significant") await announce(ctx, pr, deadline);
  },

  async block(ctx, { state, user, command, comment: source }) {
    const error = await requireMember(ctx, user, "block a change");
    if (error) return `${error} Anyone can still comment.`;
    const reason = [command.arg, command.rest].filter(Boolean).join("\n");
    if (!reason) {
      return "Add a reason: `/block <reason>`. A block MUST suggest an alternative or say what would fix the problem.";
    }
    state.blockers = state.blockers
      .filter((b) => b.user !== user)
      .concat({
        user,
        reason: reason.slice(0, 500),
        url: source.html_url,
        at: ctx.now.toISOString(),
      });
    log(state, "block", user, ctx.now, source.html_url);
  },

  async unblock(ctx, { state, user, command, comment: source }) {
    const target = handleOf(command.arg) ?? user;
    if (!state.blockers.some((b) => b.user === target)) {
      return target === user
        ? "You haven't blocked this PR."
        : `${target} hasn't blocked this PR.`;
    }
    if (target !== user && !(await isExtensionMaintainer(ctx, user))) {
      return "Only whoever blocked, or an Extension Maintainer after a WG vote, can lift a block.";
    }
    state.blockers = state.blockers.filter((b) => b.user !== target);
    log(state, "unblock", user, ctx.now, source.html_url);
  },
};

async function sweep(ctx, { closeDormant, all = false }) {
  // Commands and PR events for one PR run one at a time, but a sweep can
  // overlap them. It skips a PR whose status comment changed meanwhile.
  ctx.guardWrites = true;
  const tracked = new Set(
    [
      LABELS.minor,
      LABELS.significant,
      LABELS.sponsorNeeded,
      LABELS.lastCall,
      LABELS.blocked,
    ].map((label) => label.name),
  );
  const prs = await ctx.github.paginate(ctx.github.rest.pulls.list, {
    owner: ctx.owner,
    repo: ctx.repo,
    state: "open",
    per_page: 100,
  });
  for (const pr of prs) {
    const names = pr.labels.map((label) => label.name);
    if (!all && !names.some((name) => tracked.has(name))) continue;
    try {
      if (
        closeDormant &&
        names.includes(LABELS.sponsorNeeded.name) &&
        (await isDormant(ctx, pr.number))
      ) {
        await closeAsDormant(ctx, pr.number);
        continue;
      }
      const loaded = await loadPr(ctx, pr.number);
      await publish(ctx, loaded, await evaluatePr(ctx, loaded));
    } catch (error) {
      ctx.core.warning(`PR #${pr.number}: ${error.message}`);
    }
  }
}

async function onDispatch(ctx, inputs) {
  const since = String(inputs.since ?? "").trim();
  if (!since) return sweep(ctx, { closeDormant: false, all: true });
  if (!DATE_RE.test(since)) {
    ctx.core.setFailed("Set `since` to a date: YYYY-MM-DD.");
    return;
  }
  await ctx.core.summary.addRaw(await buildReport(ctx, since)).write();
}

// ---------------------------------------------------------------------------
// GitHub I/O.
// ---------------------------------------------------------------------------

async function loadPr(ctx, number) {
  const { github, owner, repo } = ctx;
  const { data: pr } = await github.rest.pulls.get({
    owner,
    repo,
    pull_number: number,
  });
  const list = await github.paginate(github.rest.pulls.listFiles, {
    owner,
    repo,
    pull_number: number,
    per_page: 100,
  });
  const dated = list.some((file) =>
    [file.filename, file.previous_filename].some(
      (name) => name && REVISION_RE.test(name),
    ),
  );
  const files = classifyFiles(
    list,
    dated ? await publishedRevisions(ctx) : new Set(),
  );
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: number,
    per_page: 100,
  });
  const sticky =
    comments.find((c) => c.user?.login === BOT && c.body?.includes(STICKY)) ??
    null;
  return { pr, files, sticky, state: readState(sticky?.body) };
}

async function evaluatePr(ctx, { pr, files, state }, { report = true } = {}) {
  const template = parseTemplate(pr.body, ctx);
  const result = evaluate({ files, template, state, now: ctx.now });
  result.template = template;
  if (result.kind === "revision" && report && pr.state === "open") {
    const since = [...(await publishedRevisions(ctx))].sort().at(-1);
    result.report = since ? await buildReport(ctx, since) : null;
  }
  return result;
}

async function publish(ctx, loaded, result) {
  const { pr, files, state } = loaded;
  const open = pr.state === "open";
  const notify =
    open &&
    result.phase === "passed" &&
    state.endNotice !== state.lastCall.deadline;
  if (notify) state.endNotice = state.lastCall.deadline;
  let url = loaded.sticky?.html_url;
  if (files.spec || loaded.sticky) {
    url = await upsertComment(
      ctx,
      pr.number,
      loaded.sticky,
      renderSticky(result, state),
    );
    if (url === null) return;
  }
  if (notify) {
    await comment(
      ctx,
      pr.number,
      "**Last call ended** with no blocks. An Extension Maintainer can now approve and merge this PR.",
    );
  }
  if (open) {
    await setLabels(ctx, pr, result.labels);
    await setStatus(ctx, pr.head.sha, result.status, url ?? PROCESS_URL);
  }
}

async function setLabels(ctx, pr, wanted) {
  const have = new Set(pr.labels.map((label) => label.name));
  const params = { owner: ctx.owner, repo: ctx.repo, issue_number: pr.number };
  for (const label of Object.values(LABELS)) {
    if (wanted.has(label.name) && !have.has(label.name)) {
      await ensureLabel(ctx, label);
      await ctx.github.rest.issues.addLabels({
        ...params,
        labels: [label.name],
      });
    } else if (!wanted.has(label.name) && have.has(label.name)) {
      try {
        await ctx.github.rest.issues.removeLabel({
          ...params,
          name: label.name,
        });
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
  }
}

async function ensureLabel(ctx, label) {
  if (ctx.labelsReady.has(label.name)) return;
  try {
    await ctx.github.rest.issues.getLabel({
      owner: ctx.owner,
      repo: ctx.repo,
      name: label.name,
    });
  } catch (error) {
    if (error.status !== 404) throw error;
    await ctx.github.rest.issues.createLabel({
      owner: ctx.owner,
      repo: ctx.repo,
      ...label,
    });
  }
  ctx.labelsReady.add(label.name);
}

// GitHub keeps at most 1000 statuses per commit and context, so this skips
// writes that change nothing.
async function setStatus(ctx, sha, status, targetUrl) {
  const description = truncate(status.description, 140);
  const { data } = await ctx.github.rest.repos.getCombinedStatusForRef({
    owner: ctx.owner,
    repo: ctx.repo,
    ref: sha,
  });
  const current = data.statuses.find((s) => s.context === STATUS_CONTEXT);
  if (current?.state === status.state && current.description === description) {
    return;
  }
  await ctx.github.rest.repos.createCommitStatus({
    owner: ctx.owner,
    repo: ctx.repo,
    sha,
    state: status.state,
    context: STATUS_CONTEXT,
    description,
    target_url: targetUrl,
  });
}

async function comment(ctx, number, body) {
  await ctx.github.rest.issues.createComment({
    owner: ctx.owner,
    repo: ctx.repo,
    issue_number: number,
    body,
  });
}

/** Creates or updates a comment. Returns its URL, or null if a guarded write lost a race. */
async function upsertComment(ctx, number, existing, body) {
  const params = { owner: ctx.owner, repo: ctx.repo };
  if (existing) {
    if (existing.body === body) return existing.html_url;
    if (ctx.guardWrites) {
      const { data: fresh } = await ctx.github.rest.issues.getComment({
        ...params,
        comment_id: existing.id,
      });
      if (fresh.body !== existing.body) {
        ctx.core.info(`PR #${number} changed during the sweep. Skipping it.`);
        return null;
      }
    }
    const { data } = await ctx.github.rest.issues.updateComment({
      ...params,
      comment_id: existing.id,
      body,
    });
    return data.html_url;
  }
  const { data } = await ctx.github.rest.issues.createComment({
    ...params,
    issue_number: number,
    body,
  });
  return data.html_url;
}

function once(ctx, key, load) {
  if (!ctx.cache.has(key)) ctx.cache.set(key, load());
  return ctx.cache.get(key);
}

function wgMembers(ctx) {
  return once(ctx, "members", async () => {
    try {
      const response = await fetch(CHARTER_URL);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parseCharterMembers(await response.text());
    } catch (error) {
      ctx.core.warning(`Couldn't read the WG charter: ${error.message}`);
      return null;
    }
  });
}

async function requireMember(ctx, user, action) {
  const members = await wgMembers(ctx);
  if (!members) return "I couldn't read the WG charter. Try again later.";
  if (!members.has(user)) {
    return `Only WG Members listed in the charter can ${action}.`;
  }
  return null;
}

// Extension Maintainers come from MAINTAINERS.md. Until that file exists,
// anyone with write access to the repository counts.
async function isExtensionMaintainer(ctx, user) {
  const listed = await once(ctx, "maintainers", async () => {
    try {
      const { data } = await ctx.github.rest.repos.getContent({
        owner: ctx.owner,
        repo: ctx.repo,
        path: "MAINTAINERS.md",
      });
      const handles = parseMaintainers(
        Buffer.from(data.content, "base64").toString("utf8"),
      );
      return handles.size ? handles : null;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  });
  if (listed) return listed.has(user);
  try {
    const { data } = await ctx.github.rest.repos.getCollaboratorPermissionLevel(
      { owner: ctx.owner, repo: ctx.repo, username: user },
    );
    return ["admin", "write"].includes(data.permission);
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

/** Dates of the published revisions on the default branch. */
function publishedRevisions(ctx) {
  return once(ctx, "revisions", async () => {
    const dates = new Set();
    for (const path of REVISION_PARENTS) {
      try {
        const { data } = await ctx.github.rest.repos.getContent({
          owner: ctx.owner,
          repo: ctx.repo,
          path,
        });
        for (const entry of Array.isArray(data) ? data : []) {
          if (entry.type === "dir" && DATE_RE.test(entry.name)) {
            dates.add(entry.name);
          }
        }
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    return dates;
  });
}

async function checkSdkPr(ctx, ref, pr) {
  if (!ref) {
    return "Link the SDK or `basic-host` PR under Reference Implementation.";
  }
  const self = { owner: ctx.owner, repo: ctx.repo, number: pr.number };
  if (sameRepo(ref, self) && ref.number === pr.number) {
    return "The SDK PR must be separate from this spec PR.";
  }
  let data;
  try {
    ({ data } = await ctx.github.rest.pulls.get({
      owner: ref.owner,
      repo: ref.repo,
      pull_number: ref.number,
    }));
  } catch (error) {
    if (error.status === 404) {
      return `I couldn't find the SDK PR, ${refName(ref)}.`;
    }
    throw error;
  }
  if (data.state === "closed" && !data.merged) {
    return `The SDK PR, ${refName(ref)}, was closed without merging.`;
  }
  if (!linksTo(data.body, self, ref)) {
    return `The SDK PR, ${refName(ref)}, must link back to this PR in its description.`;
  }
  return null;
}

async function postOutcome(ctx, { pr, state }, result) {
  const reviews = await ctx.github.paginate(ctx.github.rest.pulls.listReviews, {
    owner: ctx.owner,
    repo: ctx.repo,
    pull_number: pr.number,
    per_page: 100,
  });
  const latest = new Map();
  for (const review of reviews) {
    if (review.user && review.user.login !== pr.user.login) {
      latest.set(review.user.login, review.state);
    }
  }
  const approvers = [...latest]
    .filter(([, reviewState]) => reviewState === "APPROVED")
    .map(([login]) => userLink(login));
  const blocks = state.log.filter((entry) => entry.type === "block");
  const lines = [
    "### Outcome",
    "",
    `**Accepted.** ${userLink(pr.merged_by?.login ?? "unknown")} merged this ${result.kind} spec change on ${formatDate(new Date(pr.merged_at))}.`,
    "",
    state.lastCall
      ? `- Review: ${formatDate(new Date(state.lastCall.start))} to ${formatDate(new Date(state.lastCall.deadline))}`
      : "- Review: no last call on record",
  ];
  if (state.sponsor) lines.push(`- Sponsor: ${userLink(state.sponsor)}`);
  lines.push(
    `- Approved by: ${approvers.join(", ") || "nobody on record"}`,
    `- Blocks: ${blocks.length ? blocks.map((b) => `[${b.user}](${b.url})`).join(", ") : "none"}`,
  );
  await comment(ctx, pr.number, lines.join("\n"));
}

async function isDormant(ctx, number) {
  const events = await ctx.github.paginate(ctx.github.rest.issues.listEvents, {
    owner: ctx.owner,
    repo: ctx.repo,
    issue_number: number,
    per_page: 100,
  });
  const labeled = events
    .filter(
      (event) =>
        event.event === "labeled" &&
        event.label?.name === LABELS.sponsorNeeded.name,
    )
    .at(-1);
  return Boolean(
    labeled && ctx.now - new Date(labeled.created_at) > DORMANT_DAYS * DAY,
  );
}

async function closeAsDormant(ctx, number) {
  await comment(
    ctx,
    number,
    `Closing as dormant: this significant change has had no sponsor for ${DORMANT_DAYS} days. Reopen it once a WG Member sponsors it.`,
  );
  await ctx.github.rest.pulls.update({
    owner: ctx.owner,
    repo: ctx.repo,
    pull_number: number,
    state: "closed",
  });
}

async function announce(ctx, pr, deadline) {
  const webhook = process.env.APPS_WG_DISCORD_WEBHOOK;
  if (!webhook) return;
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: `Last call for a significant MCP Apps change: ${truncate(pr.title, 200)}\n${pr.html_url}\nThe review ends ${formatDate(deadline)}.`,
        allowed_mentions: { parse: [] },
      }),
    });
    if (!response.ok) {
      ctx.core.warning(`The Discord webhook returned HTTP ${response.status}`);
    }
  } catch (error) {
    ctx.core.warning(`The Discord webhook failed: ${error.message}`);
  }
}

async function buildReport(ctx, since) {
  const sinceDate = new Date(`${since}T00:00:00Z`);
  const rows = [];
  const pages = ctx.github.paginate.iterator(ctx.github.rest.pulls.list, {
    owner: ctx.owner,
    repo: ctx.repo,
    state: "closed",
    sort: "updated",
    direction: "desc",
    per_page: 100,
  });
  for await (const { data } of pages) {
    for (const pr of data) {
      if (!pr.merged_at || new Date(pr.merged_at) < sinceDate) continue;
      const names = pr.labels.map((label) => label.name);
      const kind = names.includes(LABELS.significant.name)
        ? "significant"
        : names.includes(LABELS.minor.name)
          ? "minor"
          : null;
      if (!kind) continue;
      const template = parseTemplate(pr.body, ctx);
      const { perSide, shipped } = shippedOnEachSide(template);
      const sdkMerged = template.sdkPr
        ? await isMerged(ctx, template.sdkPr)
        : false;
      rows.push({
        number: pr.number,
        title: pr.title,
        url: pr.html_url,
        kind,
        perSide,
        sdkPr: template.sdkPr,
        sdkMerged,
        ready: shipped && sdkMerged,
      });
    }
    // Sorted by update time, and a PR is updated when it merges.
    if (data.length && new Date(data.at(-1).updated_at) < sinceDate) break;
  }
  rows.sort((a, b) => a.number - b.number);
  return renderReport(since, rows);
}

async function isMerged(ctx, ref) {
  try {
    const { data } = await ctx.github.rest.pulls.get({
      owner: ref.owner,
      repo: ref.repo,
      pull_number: ref.number,
    });
    return Boolean(data.merged);
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Small helpers.
// ---------------------------------------------------------------------------

function success(description) {
  return { state: "success", description };
}

function sameRepo(a, b) {
  return (
    Boolean(a && b) &&
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.repo.toLowerCase() === b.repo.toLowerCase()
  );
}

function refName(ref) {
  return `${ref.owner}/${ref.repo}#${ref.number}`;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function truncate(text, max) {
  const value = String(text ?? "");
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function formatDate(date) {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// Links to a profile without notifying the user.
function userLink(login) {
  return `[${login}](https://github.com/${login})`;
}

/** User text on one line, with HTML and mentions defused. */
export function inline(text) {
  return truncate(String(text).replace(/\s+/g, " "), 300)
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@(?=\w)/g, "@​");
}

// Escapes backslashes as well as pipes, so a title like a\|b can't end
// the cell.
function cell(text) {
  return inline(text).replace(/[\\|]/g, "\\$&");
}
