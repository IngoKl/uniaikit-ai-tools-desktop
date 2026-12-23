![UniAiKit Desktop App](.github/banner.svg)

# UniAiKit Desktop App

UniAiKit is an open AI platform for universities. Each university runs its
own instance, with model providers of its choice and under its own rules.
The Desktop App is the Windows app that brings the platform's tools and
chats to the files on a person's computer. It is a thin client of one
platform instance: the platform decides about content, permissions and
credits, and the app renders what it is sent.

## Quick Start

You need Node 24 (`.nvmrc`), Rust via rustup and the Visual Studio C++ Build
Tools; details are in the [development guide](docs/development.md#prerequisites).

```bash
npm ci             # install exactly what package-lock.json pins
npm run dev:mock   # the UI in the browser against the mock platform: http://localhost:1430
npm run app:dev    # the real app; enter http://127.0.0.1:8000 for a local platform
npm run check      # the gate before every commit
```

## Documentation

- [docs/](docs/README.md): architecture, development guide, building and
  releasing
- [AGENTS.md](AGENTS.md): the rules for every change, for people and coding
  agents
- [contract/openapi.yaml](contract/openapi.yaml): the API contract, synced
  from the platform
- [SECURITY.md](SECURITY.md): how to report a vulnerability

## License

MIT License, see [LICENSE](LICENSE). The name, the logo, the Nib artwork and
the fonts are free to use under [their own terms](LICENSE-EXCEPTIONS.md).
