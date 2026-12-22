# Security policy

Report a suspected vulnerability privately to the repository maintainers. Do not include secrets, credentials, or unredacted evidence logs in a public issue.

## Local trust boundary

`.workstream/workstream.db` and `.workstream/evidence/` are local files. Treat write access to them as write access to the local record.

The event hash chain and Decision Receipt hashes are unkeyed SHA-256 digests. They detect accidental or partial tampering and bind content bytes. They do not authenticate an author, prevent a local writer from recomputing a new consistent chain, or provide non-repudiation. Actor labels such as `human:owner` are self-declared strings and are not login identities.

## Loopback browser server

`workstream serve` starts a read-only HTTP server on `127.0.0.1`. It has no write or command-execution endpoint and accepts `GET` only. It validates `Host`, `Origin`, and `Sec-Fetch-Site` headers to block cross-site browser writes and DNS rebinding, and sends a restrictive Content Security Policy. It never reads request bodies and stores no cookies or credentials.

Do not expose the server through a reverse proxy, port forward, or tunnel to a non-loopback interface. Its read endpoints expose local ledger metadata and evidence hashes.

## Evidence privacy

Decision Receipt bundles and full export bundles contain raw evidence bytes. Inspect those bytes before attaching them to external issues or sharing outside the trusted machine.
