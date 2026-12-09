// Tests for apps-change-process.mjs. Run them with:
//   node --test .github/scripts/apps-change-process.test.mjs
//
// They drive the bot through an in-memory fake of the GitHub API. All names
// and handles are made up.

import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as bot from "./apps-change-process.mjs";

const OWNER = "modelcontextprotocol";
const REPO = "ext-apps";
const BOT = "github-actions[bot]";
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2027-01-04T12:00:00Z");
const at = (days) => new Date(T0.getTime() + days * DAY);

const TEMPLATE = readFileSync(
  new URL("../pull_request_template.md", import.meta.url),
  "utf8",
);

const CHARTER = `# Charter

## Membership

| Name | GitHub | Level |
| --- | --- | --- |
| Lead One | [@lead-one](https://github.com/lead-one) | Lead |
| Member Two | [@member-two](https://github.com/member-two) | WG Member |
| Member Three | [@member-three](https://github.com/member-three) | WG Member |

## Operations

Contact [@not-a-member](https://github.com/not-a-member).
`;

const HOST_ROWS = [
  "| Host A | Host | Intends to ship | https://example.com/a |",
  "| Host B | Host | Implementing | https://example.com/b |",
];

/** The PR template, filled in. */
function fill({
  significant = false,
  editorial = false,
  sides = ["Host"],
  sdk = "#50",
  rows = HOST_ROWS,
  rationale = "Doing nothing.",
} = {}) {
  let body = TEMPLATE;
  // Fails if the template no longer has what the bot reads.
  const replace = (from, to) => {
    const next = body.replace(from, to);
    assert.notEqual(next, body, `The PR template has no match for ${from}`);
    body = next;
  };
  const tick = (label) => replace(`- [ ] ${label}`, `- [x] ${label}`);
  if (significant) tick("Significant");
  if (editorial) tick("Editorial only");
  sides.forEach(tick);
  for (const heading of ["Motivation and Context", "Breaking Changes"]) {
    replace(
      new RegExp(`(## ${heading}\\r?\\n\\s*)<!--.*?-->`),
      `$1${heading} text.`,
    );
  }
  replace(
    /(\*\*Security Implications:\*\*) <!--.*?-->/,
    "$1 Security text.",
  );
  if (sdk) {
    replace(/(\*\*Reference Implementation:\*\*) <!--.*?-->/, `$1 ${sdk}`);
  }
  replace(/^\|\s+\|\s+\|\s+\|\s+\|$/m, rows.join("\n"));
  if (rationale) {
    replace(/(### Rationale\r?\n\r?\n)<!--[\s\S]*?-->/, `$1${rationale}`);
  }
  return body;
}

function httpError(status) {
  return Object.assign(new Error(`HTTP ${status}`), { status });
}

class FakeGitHub {
  constructor() {
    this.prs = new Map();
    this.labels = new Set();
    this.statuses = [];
    this.reactions = [];
    this.warnings = [];
    this.contents = {
      specification: [
        { type: "dir", name: "2026-01-26" },
        { type: "dir", name: "draft" },
      ],
    };
    this.permissions = { maint: "write" };
    this.nextId = 1;
    this.now = T0;
    const gh = this;
    const entry = (number) => {
      const found = gh.prs.get(number);
      if (!found) throw httpError(404);
      return found;
    };
    this.rest = {
      pulls: {
        get: async ({ pull_number }) => ({ data: entry(pull_number).pr }),
        listFiles: async ({ pull_number }) => ({
          data: entry(pull_number).files,
        }),
        listReviews: async ({ pull_number }) => ({
          data: entry(pull_number).reviews,
        }),
        list: async ({ state }) => ({
          data: [...gh.prs.values()]
            .map((e) => e.pr)
            .filter((pr) => pr.state === state)
            .sort((a, b) =>
              (b.updated_at ?? "").localeCompare(a.updated_at ?? ""),
            ),
        }),
        update: async ({ pull_number, state }) => {
          entry(pull_number).pr.state = state;
          return { data: entry(pull_number).pr };
        },
      },
      issues: {
        listComments: async ({ issue_number }) => ({
          data: entry(issue_number).comments,
        }),
        getComment: async ({ comment_id }) => ({
          data: gh.onGetComment(gh.findComment(comment_id)),
        }),
        createComment: async ({ issue_number, body }) => ({
          data: gh.addComment(issue_number, BOT, body, "Bot"),
        }),
        updateComment: async ({ comment_id, body }) => {
          const found = gh.findComment(comment_id);
          found.body = body;
          return { data: found };
        },
        getLabel: async ({ name }) => {
          if (!gh.labels.has(name)) throw httpError(404);
          return { data: { name } };
        },
        createLabel: async ({ name }) => {
          gh.labels.add(name);
          return { data: { name } };
        },
        addLabels: async ({ issue_number, labels }) => {
          const e = entry(issue_number);
          for (const name of labels) {
            if (e.pr.labels.some((l) => l.name === name)) continue;
            e.pr.labels.push({ name });
            e.events.push({
              event: "labeled",
              label: { name },
              created_at: gh.now.toISOString(),
            });
          }
          return { data: e.pr.labels };
        },
        removeLabel: async ({ issue_number, name }) => {
          const { pr } = entry(issue_number);
          if (!pr.labels.some((l) => l.name === name)) throw httpError(404);
          pr.labels = pr.labels.filter((l) => l.name !== name);
          return { data: pr.labels };
        },
        listEvents: async ({ issue_number }) => ({
          data: entry(issue_number).events,
        }),
      },
      reactions: {
        createForIssueComment: async ({ comment_id, content }) => {
          gh.reactions.push({ comment_id, content });
          return { data: {} };
        },
      },
      repos: {
        createCommitStatus: async (status) => {
          gh.statuses.push(status);
          return { data: status };
        },
        getCombinedStatusForRef: async ({ ref }) => {
          const latest = new Map();
          for (const s of gh.statuses)
            if (s.sha === ref) latest.set(s.context, s);
          return { data: { statuses: [...latest.values()] } };
        },
        getContent: async ({ path }) => {
          if (!(path in gh.contents)) throw httpError(404);
          return { data: gh.contents[path] };
        },
        getCollaboratorPermissionLevel: async ({ username }) => ({
          data: { permission: gh.permissions[username] ?? "read" },
        }),
      },
    };
    this.paginate = async (fn, params) => (await fn(params)).data;
    this.paginate.iterator = async function* (fn, params) {
      yield await fn(params);
    };
  }

  onGetComment(found) {
    return found;
  }

  openPr(number, { author = "author-a", body = "", files, title } = {}) {
    const pr = {
      number,
      state: "open",
      merged: false,
      title: title ?? `PR ${number}`,
      body,
      user: { login: author },
      labels: [],
      head: { sha: `sha-${number}` },
      html_url: `https://github.com/${OWNER}/${REPO}/pull/${number}`,
    };
    const spec = [
      {
        filename: "specification/draft/apps.mdx",
        status: "modified",
        changes: 3,
      },
    ];
    this.prs.set(number, {
      pr,
      files: files ?? spec,
      comments: [],
      reviews: [],
      events: [],
    });
    return pr;
  }

  addComment(number, login, body, type = "User") {
    const id = this.nextId++;
    const found = {
      id,
      body,
      user: { login, type },
      html_url: `https://github.com/${OWNER}/${REPO}/pull/${number}#issuecomment-${id}`,
    };
    this.prs.get(number).comments.push(found);
    return found;
  }

  findComment(id) {
    for (const e of this.prs.values()) {
      const found = e.comments.find((c) => c.id === id);
      if (found) return found;
    }
    throw httpError(404);
  }

  sticky(number) {
    return this.prs
      .get(number)
      .comments.find(
        (c) =>
          c.user.login === BOT &&
          c.body.includes("<!-- apps-change-process -->"),
      );
  }

  /** Bot comments other than the status comment. */
  notes(number) {
    return this.prs
      .get(number)
      .comments.filter((c) => c.user.login === BOT && c !== this.sticky(number))
      .map((c) => c.body);
  }

  status(number) {
    const { sha } = this.prs.get(number).pr.head;
    return this.statuses.filter((s) => s.sha === sha).at(-1);
  }

  labelsOf(number) {
    return this.prs
      .get(number)
      .pr.labels.map((l) => l.name)
      .sort();
  }
}

async function run(gh, eventName, payload, now = T0) {
  gh.now = now;
  const core = {
    info() {},
    warning: (message) => gh.warnings.push(message),
    setFailed: (message) => {
      throw new Error(message);
    },
    summary: {
      text: "",
      addRaw(text) {
        this.text += text;
        return this;
      },
      async write() {},
    },
  };
  await bot.run({
    github: gh,
    context: { repo: { owner: OWNER, repo: REPO }, eventName, payload },
    core,
    now,
  });
  return core;
}

const prEvent = (gh, number, action, now, extra = {}) =>
  run(
    gh,
    "pull_request_target",
    { action, pull_request: { number }, ...extra },
    now,
  );

const sweep = (gh, now) => run(gh, "schedule", {}, now);

/** Posts a comment as `login` and returns the bot's reaction to it. */
async function say(gh, number, login, body, now = T0) {
  const c = gh.addComment(number, login, body);
  await run(
    gh,
    "issue_comment",
    { action: "created", issue: { number, pull_request: {} }, comment: c },
    now,
  );
  return gh.reactions.findLast((r) => r.comment_id === c.id)?.content;
}

let fetchCalls;
const realFetch = globalThis.fetch;
beforeEach(() => {
  fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url, init });
    if (url === bot.CHARTER_URL) {
      return { ok: true, status: 200, text: async () => CHARTER };
    }
    return { ok: true, status: 204, text: async () => "" };
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.APPS_WG_DISCORD_WEBHOOK;
});

describe("parsing", () => {
  test("reads the PR template as shipped, and filled in", () => {
    const empty = bot.parseTemplate(TEMPLATE);
    assert.equal(empty.hasSpecSection, true);
    assert.equal(empty.significant, false);
    assert.equal(empty.motivation, "");
    assert.equal(empty.breakingChanges, "");
    assert.equal(empty.sdkPr, null);
    assert.deepEqual(empty.positions, []);

    const t = bot.parseTemplate(fill({ significant: true }), {
      owner: OWNER,
      repo: REPO,
    });
    assert.equal(t.significant, true);
    assert.equal(t.editorial, false);
    assert.deepEqual(t.sides, { host: true, server: false });
    assert.equal(t.motivation, "Motivation and Context text.");
    assert.equal(t.breakingChanges, "Breaking Changes text.");
    assert.equal(t.security, "Security text.");
    assert.deepEqual(t.sdkPr, { owner: OWNER, repo: REPO, number: 50 });
    assert.equal(t.positions.length, 2);
    assert.equal(t.rationale, "Doing nothing.");
  });

  test("a PR without the spec section has no template", () => {
    assert.deepEqual(bot.parseTemplate("Fixes a typo."), {
      hasSpecSection: false,
    });
  });

  test("counts implementers once each, and only with a link", () => {
    const rows = bot.parsePositions(
      [
        "| Implementer | Side | Position | Link |",
        "| --- | --- | --- | --- |",
        "| Host A | Host | Shipped | https://example.com/1 |",
        "| host a | Host | Implementing | https://example.com/2 |",
        "| Host B | Host | Intends to ship | |",
        "| Host C | Host | Opposes | https://example.com/3 |",
        "| Server A | Server | Intends to ship | https://example.com/4 |",
      ].join("\n"),
    );
    assert.deepEqual(bot.tally(rows, "host"), { committed: 1, shipped: 1 });
    assert.deepEqual(bot.tally(rows, "server"), { committed: 1, shipped: 0 });
  });

  test("parses commands on the first line only", () => {
    assert.deepEqual(bot.parseCommand("/block Needs a flag.\nMore detail."), {
      name: "block",
      arg: "Needs a flag.",
      rest: "More detail.",
    });
    assert.equal(bot.parseCommand("I think /sponsor is right"), null);
    assert.equal(bot.parseCommand("/sponsored"), null);
    assert.equal(bot.parseCommand("/LAST-CALL").name, "last-call");
  });

  test("strips nested and unclosed comments", () => {
    assert.equal(bot.stripComments("a<!<!---->--b"), "a");
    assert.equal(bot.stripComments("a <!-- b --> c <!-- d"), "a  c ");
  });

  test("escapes backslashes and pipes in report cells", () => {
    const row = bot
      .renderReport("2026-01-26", [
        {
          number: 1,
          title: "a\\|b",
          url: "https://example.com/1",
          kind: "minor",
          perSide: {},
          sdkPr: null,
          ready: false,
        },
      ])
      .split("\n")
      .find((line) => line.startsWith("| [#1]"));
    assert.ok(row.includes("a\\\\\\|b"));
  });

  test("reads WG Members from the charter's Membership section only", () => {
    const members = bot.parseCharterMembers(CHARTER);
    assert.deepEqual([...members].sort(), [
      "lead-one",
      "member-three",
      "member-two",
    ]);
  });

  test("checks links between PRs", () => {
    const spec = { owner: OWNER, repo: REPO, number: 10 };
    const here = { owner: OWNER, repo: REPO };
    const elsewhere = { owner: "other", repo: "sdk" };
    assert.equal(bot.linksTo("Spec: #10.", spec, here), true);
    assert.equal(bot.linksTo("See #100", spec, here), false);
    assert.equal(bot.linksTo("line&#10;break", spec, here), false);
    assert.equal(bot.linksTo("Spec: #10.", spec, elsewhere), false);
    assert.equal(
      bot.linksTo(
        `https://github.com/${OWNER}/${REPO}/pull/10`,
        spec,
        elsewhere,
      ),
      true,
    );
  });

  test("tells moves, edits and new revisions apart", () => {
    const published = new Set(["2026-01-26"]);
    const classify = (files) => bot.classifyFiles(files, published);
    assert.deepEqual(
      classify([
        {
          filename: "specification/2026-01-26/apps.mdx",
          status: "modified",
          changes: 1,
        },
      ]),
      {
        spec: true,
        published: ["specification/2026-01-26/apps.mdx"],
        newRevision: null,
      },
    );
    assert.deepEqual(
      classify([
        {
          filename: "specification/stable/apps/2026-01-26/apps.mdx",
          previous_filename: "specification/2026-01-26/apps.mdx",
          status: "renamed",
          changes: 0,
        },
      ]),
      { spec: true, published: [], newRevision: null },
    );
    assert.deepEqual(
      classify([
        {
          filename: "specification/stable/apps/2027-03-30/apps.mdx",
          status: "added",
          changes: 9,
        },
      ]),
      { spec: true, published: [], newRevision: "2027-03-30" },
    );
    assert.equal(
      classify([{ filename: "src/app.ts", status: "modified" }]).spec,
      false,
    );
  });
});

describe("pull request events", () => {
  test("a PR outside the spec passes and gets no comment", async () => {
    const gh = new FakeGitHub();
    gh.openPr(1, { files: [{ filename: "src/app.ts", status: "modified" }] });
    await prEvent(gh, 1, "opened");
    assert.equal(gh.status(1).state, "success");
    assert.equal(gh.status(1).context, bot.STATUS_CONTEXT);
    assert.equal(gh.sticky(1), undefined);
  });

  test("a spec PR without the template waits for it", async () => {
    const gh = new FakeGitHub();
    gh.openPr(1, { body: "Adds a field." });
    await prEvent(gh, 1, "opened");
    assert.equal(gh.status(1).state, "pending");
    assert.match(gh.sticky(1).body, /Fill in the "Spec change" section/);
  });

  test("an editorial spec PR passes", async () => {
    const gh = new FakeGitHub();
    gh.openPr(1, { body: fill({ editorial: true }) });
    await prEvent(gh, 1, "opened");
    assert.equal(gh.status(1).state, "success");
    assert.deepEqual(gh.labelsOf(1), []);
  });

  test("a published revision only takes editorial fixes", async () => {
    const gh = new FakeGitHub();
    const files = [
      {
        filename: "specification/2026-01-26/apps.mdx",
        status: "modified",
        changes: 2,
      },
    ];
    gh.openPr(1, { body: fill(), files });
    await prEvent(gh, 1, "opened");
    assert.equal(gh.status(1).state, "failure");

    gh.prs.get(1).pr.body = fill({ editorial: true });
    await prEvent(gh, 1, "edited", T0, { changes: { body: {} } });
    assert.equal(gh.status(1).state, "success");
  });

  test("an unchanged status isn't written again", async () => {
    const gh = new FakeGitHub();
    gh.openPr(1, { body: fill() });
    await prEvent(gh, 1, "opened");
    await prEvent(gh, 1, "edited", T0, { changes: { title: {} } });
    assert.equal(gh.statuses.length, 1);
  });
});

describe("a significant change, start to finish", () => {
  test("sponsor, last call, block, unblock, merge", async () => {
    process.env.APPS_WG_DISCORD_WEBHOOK = "https://discord.test/hook";
    const gh = new FakeGitHub();
    gh.openPr(50, {
      body: "SDK support.",
      files: [{ filename: "src/app.ts", status: "modified" }],
    });
    gh.openPr(10, { body: fill({ significant: true }) });

    await prEvent(gh, 10, "opened");
    assert.deepEqual(gh.labelsOf(10), ["spec: significant", "sponsor-needed"]);
    assert.equal(gh.status(10).description, "Missing: Sponsor");

    // Only WG Members sponsor, and last call needs a sponsor.
    assert.equal(await say(gh, 10, "outsider", "/sponsor"), "confused");
    assert.match(gh.notes(10).at(-1), /^@outsider Only WG Members/);
    assert.equal(await say(gh, 10, "author-a", "/last-call"), "confused");
    assert.equal(await say(gh, 10, "member-two", "/sponsor"), "+1");
    assert.deepEqual(gh.labelsOf(10), ["spec: significant"]);
    assert.equal(gh.status(10).description, "Ready for /last-call");

    // Only the sponsor or an Extension Maintainer starts it.
    assert.equal(await say(gh, 10, "author-a", "/last-call"), "confused");
    assert.match(
      gh.notes(10).at(-1),
      /Only the sponsor or an Extension Maintainer/,
    );

    // The SDK PR must link back.
    assert.equal(await say(gh, 10, "member-two", "/last-call"), "confused");
    assert.match(gh.notes(10).at(-1), /must link back/);
    gh.prs.get(50).pr.body = "Implements #10.";

    // A significant change gets at least 10 days.
    assert.equal(
      await say(gh, 10, "member-two", "/last-call 2027-01-10"),
      "confused",
    );
    assert.match(gh.notes(10).at(-1), /at least 10 days/);

    assert.equal(await say(gh, 10, "member-two", "/last-call"), "+1");
    assert.deepEqual(gh.labelsOf(10), ["last-call", "spec: significant"]);
    assert.match(gh.notes(10).at(-1), /ends \*\*2027-01-14 12:00 UTC\*\*/);
    assert.equal(gh.status(10).state, "pending");
    const posts = fetchCalls.filter(
      (c) => c.url === "https://discord.test/hook",
    );
    assert.equal(posts.length, 1);
    assert.deepEqual(JSON.parse(posts[0].init.body).allowed_mentions, {
      parse: [],
    });

    // Changing the PR during last call asks for a restart, once.
    const before = gh.notes(10).length;
    await prEvent(gh, 10, "edited", at(1), { changes: { body: {} } });
    await prEvent(gh, 10, "synchronize", at(1));
    assert.equal(gh.notes(10).length, before + 1);
    assert.match(gh.notes(10).at(-1), /changed during last call/);

    // Blocks.
    assert.equal(await say(gh, 10, "outsider", "/block No."), "confused");
    assert.equal(await say(gh, 10, "member-three", "/block"), "confused");
    assert.equal(
      await say(
        gh,
        10,
        "member-three",
        "/block Needs a capability flag.",
        at(2),
      ),
      "+1",
    );
    assert.equal(gh.status(10).state, "failure");
    assert.ok(gh.labelsOf(10).includes("blocked"));
    assert.equal(
      await say(gh, 10, "member-two", "/unblock @member-three"),
      "confused",
    );
    assert.equal(await say(gh, 10, "member-three", "/unblock", at(3)), "+1");
    assert.ok(!gh.labelsOf(10).includes("blocked"));

    // The deadline passes.
    await sweep(gh, at(9));
    assert.equal(gh.status(10).state, "pending");
    await sweep(gh, at(11));
    assert.equal(gh.status(10).state, "success");
    assert.deepEqual(gh.labelsOf(10), ["spec: significant"]);
    assert.match(gh.notes(10).at(-1), /Last call ended/);
    const count = { notes: gh.notes(10).length, statuses: gh.statuses.length };
    await sweep(gh, at(12));
    assert.deepEqual(
      { notes: gh.notes(10).length, statuses: gh.statuses.length },
      count,
    );

    // Merge, and the outcome is recorded once.
    Object.assign(gh.prs.get(10).pr, {
      state: "closed",
      merged: true,
      merged_by: { login: "maint" },
      merged_at: at(12).toISOString(),
    });
    gh.prs
      .get(10)
      .reviews.push({ user: { login: "maint" }, state: "APPROVED" });
    await prEvent(gh, 10, "closed", at(12));
    await prEvent(gh, 10, "closed", at(12));
    const outcomes = gh.notes(10).filter((n) => n.startsWith("### Outcome"));
    assert.equal(outcomes.length, 1);
    assert.match(outcomes[0], /merged this significant spec change/);
    assert.match(outcomes[0], /Sponsor: \[member-two\]/);
    assert.match(outcomes[0], /Approved by: \[maint\]/);
    assert.match(outcomes[0], /Blocks: \[member-three\]\(https:/);
    assert.equal(gh.warnings.length, 0);
  });
});

describe("commands", () => {
  async function minorPr() {
    const gh = new FakeGitHub();
    gh.openPr(50, {
      body: "For #10",
      files: [{ filename: "src/app.ts", status: "modified" }],
    });
    gh.openPr(10, { body: fill() });
    await prEvent(gh, 10, "opened");
    return gh;
  }

  test("the author starts last call on a minor change without a sponsor", async () => {
    const gh = await minorPr();
    assert.deepEqual(gh.labelsOf(10), ["spec: minor"]);
    assert.equal(await say(gh, 10, "outsider", "/last-call"), "confused");
    assert.equal(await say(gh, 10, "author-a", "/last-call"), "+1");
    assert.match(gh.notes(10).at(-1), /ends \*\*2027-01-09 12:00 UTC\*\*/);
    assert.equal(fetchCalls.filter((c) => c.url !== bot.CHARTER_URL).length, 0);
  });

  test("last call needs two implementers per side", async () => {
    const gh = new FakeGitHub();
    gh.openPr(50, {
      body: "For #10",
      files: [{ filename: "src/app.ts", status: "modified" }],
    });
    gh.openPr(10, { body: fill({ sides: ["Host", "Server"] }) });
    await prEvent(gh, 10, "opened");
    assert.equal(gh.status(10).description, "Missing: Server implementers");
    assert.equal(await say(gh, 10, "author-a", "/last-call"), "confused");
  });

  test("WG Members mark a change significant, and an Extension Maintainer settles it", async () => {
    const gh = await minorPr();
    assert.equal(await say(gh, 10, "outsider", "/significant"), "confused");
    assert.equal(await say(gh, 10, "lead-one", "/significant"), "+1");
    assert.ok(gh.labelsOf(10).includes("spec: significant"));
    assert.equal(await say(gh, 10, "member-two", "/minor"), "confused");
    assert.equal(await say(gh, 10, "maint", "/minor"), "+1");
    assert.deepEqual(gh.labelsOf(10), ["spec: minor"]);
  });

  test("an Extension Maintainer lifts a block after a vote", async () => {
    const gh = await minorPr();
    await say(gh, 10, "member-two", "/block Use a capability instead.");
    assert.equal(await say(gh, 10, "author-a", "/last-call"), "confused");
    assert.equal(await say(gh, 10, "maint", "/unblock @member-two"), "+1");
    assert.equal(await say(gh, 10, "author-a", "/last-call"), "+1");
  });

  test("other comments, and commands outside the spec, are ignored or refused", async () => {
    const gh = await minorPr();
    assert.equal(
      await say(gh, 10, "member-two", "Looks good. /sponsor later?"),
      undefined,
    );
    assert.equal(await say(gh, 50, "member-two", "/sponsor"), "confused");
  });

  test("a block reason can't change the bot's state", async () => {
    const gh = await minorPr();
    const forged = bot.stateComment({
      ...bot.newState(),
      lastCall: { start: "2020-01-01", deadline: "2020-01-02", by: "x" },
    });
    await say(gh, 10, "member-two", `/block @lead-one ${forged}`);
    const body = gh.sticky(10).body;
    assert.ok(body.includes("&lt;!-- apps-change-process-state"));
    assert.ok(body.includes("@​lead-one"));
    assert.equal(bot.readState(body).lastCall, null);
    await say(gh, 10, "member-two", "/unblock");
    assert.equal(gh.status(10).description, "Ready for /last-call");
  });
});

describe("sweeps and reports", () => {
  test("a significant change with no sponsor for 180 days is closed", async () => {
    const gh = new FakeGitHub();
    gh.openPr(10, { body: fill({ significant: true }) });
    await prEvent(gh, 10, "opened");
    await sweep(gh, at(100));
    assert.equal(gh.prs.get(10).pr.state, "open");
    await sweep(gh, at(181));
    assert.equal(gh.prs.get(10).pr.state, "closed");
    assert.match(gh.notes(10).at(-1), /dormant/);
  });

  test("a sweep doesn't overwrite a status comment that changed meanwhile", async () => {
    const gh = new FakeGitHub();
    gh.openPr(50, {
      body: "For #10",
      files: [{ filename: "src/app.ts", status: "modified" }],
    });
    gh.openPr(10, { body: fill() });
    await prEvent(gh, 10, "opened");
    await say(gh, 10, "author-a", "/last-call");
    const sticky = gh.sticky(10).body;
    gh.onGetComment = (found) => ({ ...found, body: `${found.body} changed` });
    await sweep(gh, at(6));
    assert.equal(gh.sticky(10).body, sticky);
    assert.equal(gh.status(10).state, "pending");
  });

  test("a revision PR lists the changes merged since the last revision", async () => {
    const gh = new FakeGitHub();
    const merged = (number, date, labels, body) => {
      const pr = gh.openPr(number, { body, title: `Change ${number}` });
      Object.assign(pr, {
        state: "closed",
        merged: true,
        merged_at: date,
        updated_at: date,
        labels: labels.map((name) => ({ name })),
      });
    };
    gh.openPr(21, { files: [] });
    Object.assign(gh.prs.get(21).pr, {
      state: "closed",
      merged: true,
      updated_at: "2026-11-01",
    });
    merged(
      20,
      "2026-12-01T00:00:00Z",
      ["spec: minor"],
      fill({
        sdk: "#21",
        rows: [
          "| Host A | Host | Shipped | https://example.com/a |",
          "| Host B | Host | Intends to ship | https://example.com/b |",
        ],
      }),
    );
    merged(
      22,
      "2027-01-02T00:00:00Z",
      ["spec: significant"],
      fill({ significant: true }),
    );
    merged(23, "2025-12-01T00:00:00Z", ["spec: minor"], fill());
    gh.openPr(30, {
      body: "Release.",
      files: [
        {
          filename: "specification/stable/apps/2027-03-30/apps.mdx",
          status: "added",
        },
      ],
    });

    await prEvent(gh, 30, "opened");
    const body = gh.sticky(30).body;
    assert.equal(gh.status(30).state, "success");
    assert.match(body, /Revision 2027-03-30/);
    assert.match(body, /merged since 2026-01-26/);
    assert.match(body, /\[#20\].*\| 1 shipped \|.*#21 merged \| ✅ \|/);
    assert.match(body, /\[#22\].*⬜ at risk/);
    assert.doesNotMatch(body, /#23/);
  });

  test("a dispatch with a date writes the report to the job summary", async () => {
    const gh = new FakeGitHub();
    const core = await run(gh, "workflow_dispatch", {
      inputs: { since: "2026-01-26" },
    });
    assert.match(core.summary.text, /No minor or significant spec changes/);
  });
});
