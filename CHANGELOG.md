# Changelog

## 0.2.0 (2026-12-30)

### Added
- `auth: "account"`: use the Zebracat sign-in stored on your computer by `npx @zebracat/sdk login`. It spends your
  plan's credit; an API key spends your API balance.
- `accessToken`: an OAuth access token, or a function that returns one and is called before each request.

### Changed
- Needs `@zebracat/sdk` 0.4.0 or newer (was 0.2.0).

## 0.1.0 (2026-12-22)

First release: the `zebracat_plan_video`, `zebracat_answer_question`, `zebracat_generate_video` and
`zebracat_get_video` tools.
