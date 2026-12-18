# Changelog

All notable changes to `@afuchat1/engagera` are documented here.
This project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.1] — 2026-12-18

### Changed

- Error responses map to the documented Engagera codes only. A code the API no
  longer issues falls back to the class for its HTTP status, so a 429 always
  surfaces as `EngageraRateLimitError`.
- The exported `EngageraServerErrorCode` union lists only codes the API issues
  today. No runtime behaviour changed for current responses.
- Documentation and code comments describe the public API only.

## [0.3.0] — 2026-12-18

### Added

- Typed error hierarchy: `EngageraAuthError`, `EngageraRateLimitError`,
  `EngageraValidationError`, `EngageraNotFoundError`, `EngageraProviderError`
  and `EngageraStreamError`, all extending `EngageraError`. Every error carries
  `status`, `code`, `requestId` and `details`, and `errorFromResponse()` is
  exported for custom transports.
- `aiBaseUrl` client option, so AI routes can target a different host than the
  data API.
- `EngageraErrorCode`, `EngageraServerErrorCode`, `EngageraHttpErrorCode` and
  `EngageraClientErrorCode` type unions.

### Changed

- The default endpoint is the unified `https://api.afuchat.com/v1/ai`.
  `baseUrl` still overrides it, and AI routes resolve to `${baseUrl}/ai` unless
  `aiBaseUrl` is set.
- `client.agents` exposes Engagera's built-in agents only: `list()`,
  `get()` and `run()`. Unknown agent IDs throw `EngageraNotFoundError`.
- `client.memory` normalises the API's snake_case records, and applies type
  filtering and keyword search on the client. Memory routes stay scoped to
  signed-in accounts: API-key requests receive `403 platform_session_required`.
- Model names are Engagera-only; no provider or vendor names are exposed.

### Removed

- `client.workflows` and its types.
- Custom-agent CRUD: `agents.create`, `update`, `delete`, `enable`, `disable`.

### Fixed

- CommonJS consumers: the package now ships a real CommonJS build in
  `dist/cjs` instead of a lazy ESM proxy that could not be constructed, so
  `const { Engagera } = require("@afuchat1/engagera")` works.
