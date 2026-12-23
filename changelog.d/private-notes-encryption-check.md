### Compatibility
- A brain labelled `sops`, `age` or `other` that sends private notes to a public repository, or under the *Encrypted only* rule, now asks you to confirm the encryption at each push (`--encrypted`). A push to a private repository does not change.

### Security
- **Hardening: private notes and encryption.** Before a privacy-red note leaves as encrypted, Cairn checks that git-crypt is set up on this computer, and asks you to confirm an encryption label it cannot check.
