# Documentation

The Desktop App is the Windows app that brings the UniAiKit platform's
tools and chats to the files on a person's computer. It is a thin client of
one platform instance; what it does on the PC and what stays on the platform is
in [architecture: What Lives Where](architecture.md#what-lives-where).

| Page                                      | Read it when you want to …                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------------- |
| [Development guide](development.md)       | set up, run the app, make a change: a view, a native command, a string        |
| [Architecture](architecture.md)           | understand how the app is built and which rules hold it together              |
| [Building](building.md)                   | build the installer, lock a build to one instance, build offline              |
| [Releasing](releasing.md)                 | publish a version that installed apps update to; the signing key and secrets  |
| [Open decisions](open-decisions.md)       | see findings that wait for the owner before they are fixed                    |
| [Nibdive benchmark](nibdive-benchmark.md) | run Nibdive's tasks by hand and record whether it finished them, and how fast |
| [Compliance](compliance/README.md)        | review what the app does with personal data and what an operator decides      |

The rules for every change are in [AGENTS.md](../AGENTS.md) and, per area,
in `.claude/rules/`. The API contract is
[contract/openapi.yaml](../contract/openapi.yaml), copied from the platform.

## The UniAiKit Family

UniAiKit is an open AI platform for universities. Each university runs its
own instance, with model providers of its choice and under its own rules.

| Repository                  | What it is                                                                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uniaikit-ai-tools`         | The platform: a catalog of purpose-built AI tools and chatbots, used in the browser and inside the learning management system. It owns the contract. |
| `uniaikit-ai-tools-desktop` | The Desktop App (this repository).                                                                                                                   |
| `uniaikit-ai-tools-hub`     | The Hub: operators monitor several platform instances through it and distribute plugins, word blocklists and YARA rules to them.                     |
| `uniaikit-ai-tools-meta`    | The design guidelines, shared assets and landing page.                                                                                               |
