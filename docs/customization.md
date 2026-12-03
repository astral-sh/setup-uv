# Customization

This document covers advanced customization options including checksum validation, custom manifests, and problem matchers.

## Validate checksum

Downloaded archives are automatically verified using checksums bundled with this action or,
for newer, not yet bundled versions, the checksum from [`astral-sh/versions`](https://github.com/astral-sh/versions).
You can specify a checksum to override those values. The sha256 hashes can also be found on the
[releases page](https://github.com/astral-sh/uv/releases) of the uv repo.

```yaml
- name: Install a specific version and validate the checksum
  uses: astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2
  with:
    version: "0.3.1"
    checksum: "e11b01402ab645392c7ad6044db63d37e4fd1e745e015306993b07695ea5f9f8"
```

For an additional layer of protection, you can set `require-checksums: true`.
This prevents setup-uv from trusting an unknown version's checksum from
[`astral-sh/versions`](https://github.com/astral-sh/versions) *unless* it is also
present in the action's own bundled data *or* explicitly provided with `checksum`.

This can be combined with `version: latest-known` to select the newest bundled release,
meaning that this newer requires an external checksum source:

```yaml
- name: Install the latest known version of uv
  uses: astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2
  with:
    version: latest-known
    require-checksums: true
```

With this mode, you'll need to update setup-uv itself to get newer uv versions
*unless* you explicitly pass in a `checksum` with a version that post-dates the setup-uv
release.

On runners with a persistent tool cache, this mode reuses only installations previously verified
against the same digest. The first run may download uv again.

## Manifest file

By default, setup-uv reads version metadata from
the [Astral mirror](https://releases.astral.sh/github/versions/main/v1/uv.ndjson).
If the mirror request fails, it falls back to [`astral-sh/versions`](https://github.com/astral-sh/versions).
Set `download-from-astral-mirror: false` to fetch the default manifest and uv release archives directly from GitHub.

The `manifest-file` input lets you override that source with your own URL, for example to test
custom uv builds or alternate download locations. Custom manifest URLs do not fall back to the
default sources. The mirror setting does not change the custom manifest URL.

### Format

The manifest file must use the same format as `astral-sh/versions`: one JSON object per line, where each object represents a version and its artifacts. The versions must be sorted in descending order. For example:

```json
{"version":"0.10.7","artifacts":[{"platform":"x86_64-unknown-linux-gnu","variant":"default","url":"https://example.com/uv-x86_64-unknown-linux-gnu.tar.gz","archive_format":"tar.gz","sha256":"..."}]}
{"version":"0.10.6","artifacts":[{"platform":"x86_64-unknown-linux-gnu","variant":"default","url":"https://example.com/uv-x86_64-unknown-linux-gnu.tar.gz","archive_format":"tar.gz","sha256":"..."}]}
```

setup-uv currently only supports `default` as the `variant`.

The `archive_format` field is currently ignored.

```yaml
- name: Use a custom manifest file
  uses: astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2
  with:
    manifest-file: "https://example.com/my-custom-manifest.ndjson"
```

> [!NOTE]
> When you use a custom manifest file and do not set the `version` input, setup-uv installs the
> latest version from that custom manifest.

### Authentication

For a private manifest or archive, either store an encrypted `.netrc` in the repository and
decrypt it before running setup-uv, or use a GitHub Actions secret to write the file during the
workflow. Do not commit an unencrypted credentials file or put credentials in a URL.

setup-uv uses the first applicable location:

1. The path in the `NETRC` environment variable, if set. This overrides both default locations.
2. An existing `.netrc` in `working-directory`, which defaults to the GitHub workspace.
   Parent directories are not searched.
3. An existing `.netrc` in the runner's home directory (`~/.netrc`).

```netrc
machine artifacts.example.com
  login ci-user
  password YOUR_TOKEN
```

Add a `machine` entry for each host that requires authentication. For `.netrc` credentials,
setup-uv and uv both use HTTP Basic authentication, not Bearer authentication. You can put
a token in `password` if the server accepts it as a Basic password.

setup-uv sends `.netrc` credentials only over HTTPS. This is enforced even for redirects.
It does not forward these credentials to a different host on redirect.

- `default` supplies fallback credentials when no `machine` entry matches. A matching entry
  takes priority. Omit `default` to limit credentials to named hosts: otherwise, setup-uv can
  send the fallback credentials to any HTTPS host listed in the custom manifest.
- `macdef` starts a named block of FTP commands. setup-uv skips the block through the next
  blank line and does not execute its commands.

This does not change authentication for the built-in manifest or its archives.

## Add problem matchers

This action automatically adds
[problem matchers](https://github.com/actions/toolkit/blob/main/docs/problem-matchers.md)
for python errors.

You can disable this by setting the `add-problem-matchers` input to `false`.

```yaml
- name: Install the latest version of uv without problem matchers
  uses: astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2
  with:
    add-problem-matchers: false
```
