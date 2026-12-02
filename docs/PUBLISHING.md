# Publishing to the VS Code Marketplace

The extension ID is `publisher.name` from `package.json`. This repository uses:

```text
pr-g.git-diff-panel
```

The ID is permanent once published. If you want a different publisher ID,
change `publisher` in `package.json` **before** the first publish, and create
that publisher in the Marketplace.

## 1. Create the GitHub repository

Create an empty repository named `vscode-git-diff-panel`, then:

```bash
git remote add origin git@github.com:pr-g/vscode-git-diff-panel.git
git push -u origin main
```

The README badges assume this repository path. Update the URLs in
`README.md`, `README_CN.md`, `package.json`, and this workflow if you use a
different account or repository name.

## 2. Create a Marketplace publisher

1. Open <https://marketplace.visualstudio.com/manage>.
2. Sign in with a Microsoft account.
3. Create a publisher. Set the **ID** to `pr-g` (or change `publisher` in
   `package.json` to match).
4. Keep the publisher ID and display name; they appear on the listing.

## 3. Authenticate with Trusted Publishing

The release workflow publishes from GitHub Actions, so use Marketplace Trusted
Publishing instead of a Personal Access Token (PAT). This eliminates the PAT
and does not require an Azure DevOps organization.

1. Open <https://marketplace.visualstudio.com/manage> and sign in with the
   Microsoft account that owns the `pr-g` publisher.
2. Open the publisher and select **Trusted Publishing**.
3. Expand **Create** and fill in:
   - **Policy name**: `Release workflow`
   - **Repository owner**: `pr-g`
   - **Repository**: `vscode-git-diff-panel`
   - **Workflow**: `release.yml`
   - **Environment**: leave empty (the workflow uses no GitHub environment)
4. Select **Create**.

The policy must match the repository owner, repository, and workflow filename
exactly. The workflow requests a short-lived token through `--oidc`, so no
`VSCE_PAT` secret is needed. For a private repository, run the workflow once
within 48 hours of creating the policy to activate it.

### Fallback: Personal Access Token

Use a PAT only for manual publishing from your machine:

1. Open <https://dev.azure.com> and sign in with the same Microsoft account.
2. User settings → **Personal access tokens** → **New Token**.
3. Organization: **All accessible organizations**.
4. Scopes: **Custom defined** → **Marketplace** → **Manage**.
5. Create the token and copy it immediately (it is shown once).

If your account has no Azure DevOps organization yet, create one first; the
Marketplace publisher and the PAT must belong to the same Microsoft account.

## 4. Publish from the command line

```bash
npm ci
npm test

# Option A: log in once and let vsce store the token
npx vsce login pr-g
npx vsce publish

# Option B: pass the token directly
VSCE_PAT=xxxxxxxx npx vsce publish
```

Useful variants:

```bash
npx vsce package                 # build git-diff-panel-0.7.5.vsix
npx vsce publish patch           # bump patch version, then publish
npx vsce publish minor           # bump minor version, then publish
npx vsce publish --pre-release   # publish a pre-release version
```

The first publish creates the listing. Later publishes update it. The public
page is:

```text
https://marketplace.visualstudio.com/items?itemName=pr-g.git-diff-panel
```

## 5. Publish from GitHub Actions

The repository includes `.github/workflows/release.yml`. It runs on tags
matching `v*`, packages the VSIX, publishes to the Marketplace, and attaches
the VSIX to a GitHub Release.

1. Create the Trusted Publishing policy from step 3.
2. Make sure `package.json` already has the version you want to release.
3. Create and push a tag:

```bash
git tag v0.7.5
git push origin v0.7.5
```

The workflow does not bump the version for you. If the version in
`package.json` already exists on the Marketplace, publishing fails; bump it and
tag again.

## 6. Optional: Open VSX

Open VSX is used by VSCodium, Gitpod, and some other editors. It is independent
of the Microsoft Marketplace.

```bash
npx ovsx publish git-diff-panel-0.7.5.vsix -p "$OVSX_PAT"
```

Create a token at <https://open-vsx.org> and add it as the `OVSX_PAT` secret if
you want to publish there too. The release workflow does not publish to Open
VSX by default; add a step if you need it.

## Checklist before publishing

- `publisher` and `name` match the intended extension ID.
- `version` is greater than the last published version.
- `README.md`, `LICENSE`, and `CHANGELOG.md` are present.
- `media/icon.png` is a 128×128 PNG.
- `npm test` passes.
- `npx vsce package` succeeds and the VSIX contains only expected files.
- The README does not promise commands or settings that are missing.

## Common errors

| Error | Cause | Fix |
| :--- | :--- | :--- |
| `Publisher not found` | `publisher` in `package.json` differs from the Marketplace publisher ID | Create the publisher or fix `publisher` |
| `401` / `403` with `--oidc` | Trusted Publishing policy missing, or its repository/workflow values do not match | Recreate the policy with the exact owner, repository, and workflow filename |
| `401` / `403` with a PAT | PAT expired, wrong account, or missing Marketplace Manage scope | Create a new PAT with the right scope |
| `Extension version already exists` | Version was already published | Bump `version` and republish |
| `Missing repository` | `repository` is absent from `package.json` | Add the GitHub URL |
| `Icon must be a PNG` | Icon is SVG or another format | Use a 128×128 PNG |
| VSIX missing files | `.vscodeignore` excludes them | Adjust `.vscodeignore` and repackage |
