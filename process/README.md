# MCP Apps change process

> **Draft for WG review, 2026-12-08.** This isn't in effect yet. Until the WG adopts it, spec
> changes are introduced according to the WG charter.

MCP Apps is a Stable MCP extension. By MCP's rules and the WG charter, the Maintainers approve
changes ([SEP-3392]) in accordance with WG decisions. Stable behaviour only changes in a new
revision.

Demand and adoption guide how the spec evolves. A feature enters the spec when Hosts and Servers
commit to ship it. It becomes stable once they do.

The proposed change process covers the following:

- when a change needs a proposal
- what makes a feature stable
- how we handle breaking changes, security changes and vendor features

## What a change needs

Most changes are plain issues and pull requests. Every PR MUST be approved by at least one
Extension Maintainer. The approver MUST NOT be the person who opened the PR. Spec changes need
more.

| Change                  | Example                             | Needs                                                                                        |
| ----------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------- |
| Editorial               | A typo, a broken link               | Approval                                                                                     |
| Outside the spec        | SDK, examples, docs, tests          | Approval                                                                                     |
| Minor spec change       | A new optional field                | [SDK support](#workflow), [implementers](#implementers), a 5-day [review](#review), approval |
| Significant spec change | A new capability, a changed default | A proposal, a [sponsor](#sponsors), SDK support, implementers, a 10-day review, approval     |
| Core MCP change         | Moving Apps into core               | A SEP in the [core repository][core].                                                        |

A **minor** spec change only adds something. Examples are a new optional field, a new value in an
open enum, a notification that Hosts can ignore, or a rule for something the spec left undefined.
Changing or removing an accepted feature that nobody ships yet is also minor.

A **significant** spec change does more. It adds a capability area, changes a published
requirement or default, or touches sandboxing, CSP, permissions, origins or consent. Deprecations
and vendor features are significant too. So is changing or removing anything that a Host or
Server already ships.

If it's unclear which kind a change is, it MUST be treated as significant. Anyone MAY ask for a
proposal on a PR. An Extension Maintainer settles disagreements.

## Workflow

For a spec change:

1. **Open a PR.** GitHub fills in the description from the
   [PR template](../.github/pull_request_template.md). It's the template MCP repositories use, plus
   two sections for spec changes. A spec PR MUST fill in "Spec change". A significant change MUST
   also fill in "Significant change". That description is its proposal.
2. **Find a sponsor.** A significant change MUST have a [sponsor](#sponsors) before review. Ask in
   `#mcp-apps-wg` or at a WG meeting. The sponsor comments `/sponsor` on the PR.
3. **Implement it in the SDK or `basic-host`.** The implementation MUST be its own PR, separate
   from the spec PR. The two PRs MUST link to each other. The implementation PR MUST be open
   before the review starts.
4. **Find implementers.** Before the review starts, two Hosts, two Servers, or both MUST say they
   intend to ship it. See [Implementers](#implementers).
5. **Run the review.** The sponsor starts it by commenting `/last-call`. If a minor change has no
   sponsor, its author does. The review MUST last at least 5 days for a minor change, and 10 for a
   significant one. The [bot](#automation) posts the deadline and labels the PR `last-call`, so WG
   Members can find it. For a significant change, it also posts in `#mcp-apps-wg`. The sponsor
   SHOULD add a significant change to the next meeting's agenda.
6. **Get approval.** An Extension Maintainer MUST NOT approve the PR before the deadline. If
   nobody blocked, an Extension Maintainer approves the PR, and it merges into `draft/`. The bot
   records the outcome on the PR, with links to any blocks. If someone blocks, see
   [Review](#review).
7. **Ship it.** Once Hosts or Servers ship the change, it moves into a
   [stable revision](#stable-revisions).

For example, two Hosts say on a PR that they'll ship a new notification. On 9 January, the author
comments `/last-call`, and the bot sets the deadline to 14 January. Nobody blocks. On 14 January,
an Extension Maintainer approves and merges the PR.

A proposal lives in its PR description, not in a separate file. We call proposals "Apps
proposals", not SEPs. They don't get SEP numbers, and the Core Maintainers don't vote on them.

## Automation

A bot runs the routine parts of this process on spec PRs. It checks the PR description and lists
what's missing in a comment. It sets the labels, posts deadlines and records outcomes. Its status
check stays pending until the review ends, so the PR can't merge early.

Commands go on the first line of a PR comment:

| Command                   | Who                                                                                          | What it does                                     |
| ------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `/sponsor`                | A WG Member                                                                                  | Sponsors the change                              |
| `/significant`            | A WG Member                                                                                  | Treats the change as significant                 |
| `/minor`                  | An Extension Maintainer                                                                      | Undoes `/significant`                            |
| `/last-call [YYYY-MM-DD]` | The sponsor or an Extension Maintainer. For a minor change with no sponsor, also the author. | Starts the review. A date sets a later deadline. |
| `/block <reason>`         | A WG Member                                                                                  | Blocks the change                                |
| `/unblock [@user]`        | Whoever blocked, or an Extension Maintainer after a vote                                     | Lifts a block                                    |

The bot also closes dormant proposals, and lists the accepted changes on each revision PR.

## Sponsors

The sponsor MUST be a WG Member. Leads count as WG Members, and the [charter][Charter] lists
everyone. By sponsoring, a WG Member says the problem is worth the group's time.

The sponsor runs the proposal. They start the review, restart it if the text changes a lot, and
bring disagreements to a WG meeting.

A proposal's state is its PR's state. The bot sets the labels:

| PR                              | Meaning                                                                     |
| ------------------------------- | --------------------------------------------------------------------------- |
| Open, labelled `sponsor-needed` | No sponsor yet.                                                             |
| Open                            | Has a sponsor. People review it informally on the PR.                       |
| Open, labelled `last-call`      | The review deadline is running.                                             |
| Merged                          | Accepted. Its spec text is in `draft/`.                                     |
| Closed                          | Rejected, withdrawn, superseded or dormant. The closing comment says which. |

Authors MAY withdraw their own proposal by closing the PR. A proposal with no sponsor for 180 days
is dormant, and the bot closes it. It can be reopened once it has a sponsor.

## Implementers

Hosts and Servers are the two sides. A Host change MUST have two Hosts that intend to ship it. A
Server change MUST have two Servers. A change to both MUST have two of each. This applies even to
optional behaviour. A Server's Views count as part of that Server.

The two on each side MUST be from different organizations. `basic-host`, the example servers in
this repository and test harnesses don't count as implementers. Editorial fixes need no
implementers. Neither do changes that only write down what implementations already do.

Core MCP asks for one reference implementation. The SDK or `basic-host` PR covers that. We also
ask for implementers, because a feature that only one Host or Server wants doesn't belong in the
spec. The [WHATWG] has a similar rule.

People and implementers are separate. WG Members, sponsors and Extension Maintainers act as
individuals. They don't speak for their employers. Approving a PR doesn't mean your company will
ship it. If you also speak for your Host or Server, you MUST say so explicitly.

Each spec PR MUST track where Hosts and Servers stand:

| Position        | Meaning                                  |
| --------------- | ---------------------------------------- |
| Shipped         | Released to users                        |
| Implementing    | Work has started. Link to it.            |
| Intends to ship | Plans to ship it. Link to the statement. |
| Neutral         | No objection and no plans                |
| Opposes         | Objects, with a reason                   |
| No signal       | Hasn't said                              |

A position MUST come from someone who can speak for that Host's or Server's plans. They MAY post
it on the PR, in the host forum or in a public tracker. A review or approval on the PR is not a
position. The proposal SHOULD respond to every "Opposes".

## Review

Review follows MCP's [working-group rules][WG decisions], which MCP calls "lazy consensus". Nobody
has to vote yes. If nobody blocks by the deadline, the WG has agreed. This doesn't replace
implementers. They commit before the review starts.

- Any WG Member MAY block, with `/block` and a reason. A block MUST suggest an alternative or say
  what would fix the problem.
- Anyone MAY comment. The proposal SHOULD answer real concerns.
- If the text changes a lot during review, the deadline MUST restart.
- Usually the proposal changes, and whoever blocked lifts the block with `/unblock`. If not, the
  WG votes. A Lead or three WG Members MAY also call a vote. If the vote overrules the block, an
  Extension Maintainer lifts it.
- A vote counts only if at least half the active WG Members take part. A simple majority wins, but
  scope changes need two-thirds. If the vote doesn't settle it, a Lead escalates it to the Core
  Maintainers.

## Stable revisions

Accepted changes wait in `draft/`. Before each release, we check which ones are ready. A change
MUST NOT go into a stable revision until it's ready. It's ready when all of these are true:

1. On each side that builds it, at least one of the two implementers has shipped it to users.
2. Its SDK or `basic-host` PR has merged. SDK changes are in a released version.
3. A test covers it. Today, that's an E2E test or an example. Later it will be a conformance test
   ([#674], [#743]).
4. The threat model covers any new capability, trust boundary or data flow.
5. Nobody is blocking it.

This matches [SEP-3392], which asks for two independent implementations that work together, one
client and one server. For a change on one side, the SDK stands in for the other side.

Editorial fixes and rules for undefined behaviour MAY go in as soon as they're accepted.

A change that isn't ready is "at risk". The release goes ahead without it. If it misses two
releases in a row, the sponsor MUST bring it back with new evidence or propose removing it.

### Releases

Revisions follow the core MCP [release cycle], in late March and late September. The next is
planned for 2027-03-30. A month before, core MCP freezes. An Extension Maintainer MUST then open
the revision PR. It MUST list each accepted change, its implementer positions and whether it's
ready. The bot drafts this list on the PR. If nothing is ready, we skip that release.

A published revision MUST NOT change, except for editorial fixes. Each revision lives in
`specification/stable/apps/<date>/`, next to `draft/`, as [SEP-3392] requires. It MUST say which
core MCP revisions it works with. `draft/` has a changelog, and each entry MUST link to its PR.

The SDK has its own version numbers. APIs for accepted but unreleased changes MUST be marked
`@experimental`. Each SDK release MUST say which Apps revisions it supports.

## Compatibility

A breaking change MUST have a proposal, a migration plan and at least 12 months' notice. The
[compatibility rules](./COMPATIBILITY.md) say what counts as breaking and how to make a breaking
change. They also cover security changes and vendor features.

## Open questions

1. At release time, is one shipping implementer per side enough? Or should both have shipped?
2. Is two Servers the right bar for Server changes? There are far more Servers than Hosts. Two of
   them are easier to find, but they prove less.

## Where this comes from

Most of these ideas come from MCP itself or from other open protocols.

- **MCP:** [SEP-3392], the [working-group rules][WG decisions], the [SEP guidelines] and the
  [feature lifecycle][Feature lifecycle].
- **[WHATWG]:** New features need two implementers. Implementer positions are recorded.
- **[W3C]:** Features that aren't ready drop out of a release instead of delaying it.
- **[GraphQL], [PEP 1] and [EIP-1]:** Sponsors, prototypes before review, and restarting review
  after big changes.

[#674]: https://github.com/modelcontextprotocol/ext-apps/issues/674
[#743]: https://github.com/modelcontextprotocol/ext-apps/issues/743
[core]: https://github.com/modelcontextprotocol/modelcontextprotocol
[Charter]: https://modelcontextprotocol.io/community/working-groups/apps
[Feature lifecycle]: https://modelcontextprotocol.io/community/feature-lifecycle
[release cycle]: https://modelcontextprotocol.io/community/release-cycle
[SEP guidelines]: https://modelcontextprotocol.io/community/sep-guidelines
[SEP-3392]: https://modelcontextprotocol.io/seps/3392-extension-lifecycle
[WG decisions]: https://modelcontextprotocol.io/community/working-interest-groups#making-decisions
[EIP-1]: https://eips.ethereum.org/EIPS/eip-1
[GraphQL]: https://github.com/graphql/graphql-spec/blob/main/CONTRIBUTING.md
[KEP template]: https://github.com/kubernetes/enhancements/tree/master/keps/NNNN-kep-template
[Kubernetes]: https://kubernetes.io/docs/reference/using-api/deprecation-policy/
[Matrix]: https://spec.matrix.org/proposals
[PEP 1]: https://peps.python.org/pep-0001/
[RFC 2119]: https://www.rfc-editor.org/rfc/rfc2119
[RFC 6648]: https://www.rfc-editor.org/rfc/rfc6648
[RFC 8174]: https://www.rfc-editor.org/rfc/rfc8174
[TC39]: https://tc39.es/process-document/
[Vulkan]: https://docs.vulkan.org/spec/latest/chapters/extensions.html
[Wayland]: https://gitlab.freedesktop.org/wayland/wayland-protocols/-/blob/main/GOVERNANCE.md
[W3C]: https://www.w3.org/policies/process/
[WHATWG]: https://whatwg.org/working-mode
