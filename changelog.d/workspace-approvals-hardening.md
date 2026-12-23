### Security
- **Assisted level: a search no longer reads a password file on its way.** A search through a folder (`grep -r`, `rg`, a `diff` of folders, `findstr /s`, a listing piped into a reader) or a wildcard (`cat *`) is asked when a file named like a password or key file is in its way. The check goes by file names and covers commands, not a tool's own search.
- **A rule for one agent holds in tools that do not name their agents.** Kiro and Codex do not say which agent asks: an *Ask me* or a *Never* set for one agent now holds for the whole session there.
