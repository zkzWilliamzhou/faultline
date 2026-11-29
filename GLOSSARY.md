# Faultline Glossary

This file is the domain vocabulary used by `improve-codebase-architecture`. Use these exact terms.

- **Envelope** — The JSON-safe description of an error: its kind, name, message, frames, props, cause, realm, time and fingerprint. The Envelope is the unit that crosses a realm.
- **Frame** — One parsed stack entry: function name, file, line, column, and origin type. Frames are the evidence in an Envelope.
- **Cause Chain** — The ordered sequence of Envelopes linked by `cause`, used to preserve the original failure through several layers of wrapping.
- **Fingerprint** — The stable identifier derived from the kind, name, message and normalised frames of an Envelope. It is how two reports of the same fault are recognised as one.
- **Realm** — An execution context that cannot share object identity with another: a page, worker, iframe or Node thread.
- **Port** — Any object exposing `postMessage` and a message-event subscription. A Port moves Envelopes between Realms.
- **Receiver** — The adapter that recognises Faultline Envelopes on a Port without disturbing application messages.
- **Source Map** — Generated-to-original position data, applied to Frames so a fingerprint survives minification.
- **Checkpoint** — (Not part of Faultline; defined here to avoid cross-project ambiguity.)
