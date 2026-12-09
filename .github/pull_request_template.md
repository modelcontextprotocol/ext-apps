<!--
Describe the change and why it's needed. Link related issues.

Spec changes: fill in "Spec change" below. Significant changes also fill in "Significant change".
Other PRs: delete everything below this comment.

The change process: https://github.com/modelcontextprotocol/ext-apps/blob/main/process/README.md
-->

## Spec change

- [ ] Editorial only. No requirement changes. Skip the rest of this template.
- [ ] Significant. Fill in "Significant change" below.

**Sides:** <!-- Check each side that has to build it. -->

- [ ] Host
- [ ] Server

**Problem:** <!-- Who needs this? Link to issues and real Apps. -->

**Change:** <!-- What does the spec now require or define? -->

**Compatibility:** <!-- Is it additive? How does a peer detect support? -->

**Security:** <!-- What changes in the threat model? Write "none" if nothing does. -->

**SDK PR:** <!-- Link to the SDK or basic-host PR. It must be a separate PR. -->

### Implementer positions

<!--
One row per Host or Server. Side: Host or Server.
Position: Shipped, Implementing, Intends to ship, Neutral, Opposes or No signal.
Link to where someone who can speak for that Host or Server said it.
-->

| Implementer | Side | Position | Link |
| ----------- | ---- | -------- | ---- |
|             |      |          |      |

## Significant change

<!-- Delete this section for a minor change. A WG Member sponsors it by commenting /sponsor. -->

**Supersedes:** <!-- Link to an older proposal, if any. -->

### Alternatives

<!-- What else did you consider, including doing nothing? Why did each one lose? -->

### Migration

<!--
What happens when an old Host meets a new View? And a new Host meets an old View?
Does anyone already ship a draft version? How will they move over?
Does the Host apply it before ui/initialize? This matters for sandbox, CSP and permissions.
For a breaking change or deprecation: who changes what, how do they find out, what replaces it,
and in which revisions?
-->

### Abuse

<!--
How could a malicious Server, View or Host abuse this? What stops them?
If you loosen a default or a security rule, explain why an opt-in won't work.
-->

### Open questions

<!-- What do you want the WG to decide? -->
