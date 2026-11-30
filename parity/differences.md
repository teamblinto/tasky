# Intentional differences from the prototype

The parity harness compares the new app with the prototype at `07e43a7`
(implementation-plan §5). Anything that differs and isn't listed here is a bug.

## Rules (implementation-plan §5.6)

- Each entry points to its reason:
  - a security fix in [security.md §7](../docs/security.md#7-findings),
  - collaboration ([feature-inventory Part D](../docs/feature-inventory.md#part-d--real-time-collaboration-new-the-prototype-has-none)),
  - or an owner decision (O1–O16, D1–D11, or the consolidated product decisions).
- Each entry names the captures, behaviour scripts or selector fields it affects.
- A screenshot mask for an entry goes in `parity/masks.ts` with the same reason.
- The owner signs off the list before launch (Phase 17).

## Entries

None yet.

| # | What differs | Where (captures / scripts / selectors) | Reason (pointer) | Phase |
|---|---|---|---|---|
