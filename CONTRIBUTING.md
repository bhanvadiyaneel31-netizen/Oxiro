# Contributing

Thanks for your interest in improving Oxiro.

## Before opening a change

1. Check existing issues and pull requests for related work.
2. For significant changes, open an issue first to discuss scope and compatibility.
3. Keep changes focused and include tests for behavior changes.
4. Never include credentials, production configuration, customer data, message contents, or personal information.

## Development setup

Follow the setup steps in the root [README](README.md), then review:
- [Backend development guide](backend/README.md)
- [Frontend development guide](frontend/README.md)

## Verification

Run the checks relevant to your change. Available scripts include:

Backend:
```bash
cd backend
npm run build
npm test
```

Frontend:
```bash
cd frontend
npm run typecheck
npm run lint
npm test
npm run build
```

Some tests require local MongoDB/Redis services or isolated test configuration. Never point tests at production services.

## Pull requests

- Explain the problem and the intended behavior.
- Describe important implementation decisions and security implications.
- Include test commands and their actual results.
- Update documentation and configuration examples when needed.
- Keep unrelated formatting or refactoring out of the change.
- Do not include real WhatsApp sends, production migrations, or live Meta account mutations in verification.

By submitting a contribution, you confirm that you have the right to submit the work. Project licensing terms will be defined in the repository's license file when one is added.
