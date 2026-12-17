# Documentation

UniAiKit Desktop is the Windows app for UniAiKit. It is a **thin client**:
the platform decides about content, permissions and credits, and the app
renders what it is sent and does only what must happen on the PC (files,
tray, hotkeys, dictation).

| Page                                | Read it when you want to …                                                   |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| [Getting started](../README.md)     | install the tools, run the app, build the installer                          |
| [Architecture](architecture.md)     | understand how the app is built and which rules hold it together             |
| [Development guide](development.md) | make a change: add a view, a native command, a string, a contract field      |
| [Releasing](releasing.md)           | publish a version that installed apps update to; the signing key and secrets |

The API contract is [contract/openapi.yaml](../contract/openapi.yaml), copied
from the platform repo. Rules for coding agents and reviewers live in
[AGENTS.md](../AGENTS.md) and `.claude/rules/`.
