# MCP Apps compatibility rules

> **Draft for WG review, 2026-12-08.** This isn't in effect yet. It's part of the
> [change process](./README.md).

These rules say which changes break existing software, and how to make one safely. They also cover
security changes and vendor features.

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT",
"RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as
described in BCP 14 ([RFC 2119], [RFC 8174]) when, and only when, they appear in all capitals, as
shown here.

## What counts as breaking

A change is breaking if it can make existing software fail or lose a feature. Existing software
means anything that follows the latest stable revision. These changes are breaking:

- removing or renaming anything
- making an optional field required
- changing a default
- giving an existing value a new meaning
- removing a guarantee that Views rely on, like `allow-same-origin` in the sandbox

A breaking change MUST follow the [breaking-change steps](#making-a-breaking-change).

Some rules already let Hosts restrict more, such as the allowed CSP domains. Restricting more there
isn't breaking, because Views can't rely on more than the rule promises.

These changes aren't breaking, as long as peers
[ignore what they don't recognise](#ignore-what-you-dont-recognise):

- new optional fields
- new values in open enums
- new messages behind a capability
- new permissions that a View requests and a Host can refuse
- rules for behaviour the spec left undefined

## Ignore what you don't recognise

The draft will add these rules. A peer:

- MUST ignore fields and notifications it doesn't recognise
- MUST answer unknown requests with JSON-RPC error `-32601`
- MUST treat enums as closed, unless the spec marks them open

The schemas MUST follow the same rules. Today they don't. The 2026-01-26 `schema.json` closes 27
of its 39 definitions, so a peer that validates against it rejects any new field ([#844], [#845],
[#847]). Until a revision fixes this, a peer MUST NOT send new fields to peers that haven't said
they support them.

## Making a breaking change

1. **Write a proposal with a migration plan.** It MUST say who's affected and what they need to
   change. It MUST explain what happens when an old Host meets a new View, and the other way
   around.
2. **Make sure the replacement is stable.** A replacement MUST already be in a published revision,
   or ship in the same one. Some changes have no replacement, for example when a feature is
   unsafe.
3. **Announce it in one revision.** The spec and schema MUST mark the feature deprecated. The SDK
   MUST mark it `@deprecated` and warn at runtime. The changelog MUST list it. If a default or rule
   changes, the new behaviour MUST be available as an opt-in first.
4. **Wait at least 12 months.** The change MUST NOT take effect until 12 months after it's
   announced. It takes effect in the first revision after that. Core MCP uses the same period.
5. **Keep old peers working.** A Host and a View agree on a revision in `ui/initialize`. The Host
   MUST give the View that revision's behaviour. But the Host applies the sandbox, CSP and
   permissions before `ui/initialize`. So a CSP or sandbox change MUST NOT be made until the Host
   can learn the revision earlier.
6. **Support older revisions in the SDK.** The SDK MUST support every Apps revision from the last
   12 months. Today, `AppBridge` only supports the latest one.

## Security changes

- **Prefer opt-ins to looser defaults.** A new power SHOULD be something a View asks for and a
  Host can refuse, like `wasm-unsafe-eval` ([#605]) or Trusted Types ([#378]).
- **Loosening security is always [significant](./README.md#what-a-change-needs)**, even when
  nothing breaks. The proposal MUST explain why an opt-in won't work.
- **Tightening security can be breaking**, like a stricter default CSP. If the spec promised the
  old behaviour, the change MUST follow the [breaking-change steps](#making-a-breaking-change).
  Developers SHOULD be able to see violations before they're enforced.
- **Fixing `basic-host` isn't a spec change.** Sometimes it's looser than the spec ([#199]). Views
  might rely on that, so fixes SHOULD be announced one SDK release ahead.
- **Active vulnerabilities.** A Host MAY always refuse a View, a message or a capability.
  Vulnerabilities SHOULD be reported through [SECURITY.md](../SECURITY.md). The Extension
  Maintainers SHOULD tell affected Hosts privately. If there's a public advisory or a known exploit
  and no fix, the 12 months MAY shrink to 90 days, as in core MCP ([Feature lifecycle]).

## Vendor features

Hosts MAY ship their own features under their own prefix, like `openai/…`, without the WG's
approval. Hosts and Servers that experiment with a proposal that isn't accepted yet MUST use their
own prefix or an `experimental` capability. They MUST NOT use the proposal's final names.

To bring vendor features into the spec, each feature MUST get its own
[proposal](./README.md#workflow). The proposal MUST give it a neutral `ui` name, and map each
vendor name to it. It SHOULD include any usage data the vendor has. The vendor's Host counts as one
of the two [implementers](./README.md#implementers). At release time, only shipping the neutral
name counts.

The spec MUST NOT adopt a prefixed name, because prefixed names tend to get stuck ([RFC 6648]).
After the neutral name ships, the vendor's Host SHOULD accept both names for at least one more
revision.

[#199]: https://github.com/modelcontextprotocol/ext-apps/issues/199
[#378]: https://github.com/modelcontextprotocol/ext-apps/pull/378
[#605]: https://github.com/modelcontextprotocol/ext-apps/issues/605
[#844]: https://github.com/modelcontextprotocol/ext-apps/pull/844
[#845]: https://github.com/modelcontextprotocol/ext-apps/pull/845
[#847]: https://github.com/modelcontextprotocol/ext-apps/pull/847
[Feature lifecycle]: https://modelcontextprotocol.io/community/feature-lifecycle
[RFC 2119]: https://www.rfc-editor.org/rfc/rfc2119
[RFC 6648]: https://www.rfc-editor.org/rfc/rfc6648
[RFC 8174]: https://www.rfc-editor.org/rfc/rfc8174
