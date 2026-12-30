# svn

> An Action for SVN checkout, automatic updates, and commits.

## Usage

### Checkout

The action automatically detects whether the workspace is an SVN working copy. It runs `svn checkout` on the first run and `svn update` on subsequent runs.

```yaml
- name: Checkout source
  uses: nuintun/svn@v1
  with:
    command: checkout
    repository: ${{ vars.SVN_URL }}
    workspace: source
    username: ${{ secrets.SVN_USERNAME }}
    password: ${{ secrets.SVN_PASSWORD }}
```

### Commit

The action automatically schedules missing files for deletion and adds new files before committing.

```yaml
- name: Commit changes
  uses: nuintun/svn@v1
  with:
    command: commit
    workspace: target
    username: ${{ secrets.SVN_USERNAME }}
    password: ${{ secrets.SVN_PASSWORD }}
    message: Deploy configuration
```

## Inputs

| Name                     | Required | Description                                                                                                                                                         |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command`                | Yes      | `checkout` or `commit`.                                                                                                                                             |
| `repository`             | Checkout | SVN repository URL.                                                                                                                                                 |
| `workspace`              | Yes      | Local SVN working copy path.                                                                                                                                        |
| `username`               | Yes      | SVN username.                                                                                                                                                       |
| `password`               | Yes      | SVN password. Passed to the SVN client through standard input.                                                                                                      |
| `message`                | Commit   | Commit message.                                                                                                                                                     |
| `revision`               | No       | Revision to check out or update to.                                                                                                                                 |
| `trustServerCertificate` | No       | Comma-separated certificate failures to trust: `unknown-ca`, `cn-mismatch`, `expired`, `not-yet-valid`, or `other`. No certificate failures are trusted by default. |
| `language`               | No       | Log language: `auto`, `en`, or `zh-CN`. Defaults to `auto`.                                                                                                         |

## Requirements

- The runner must have Subversion 1.14 or newer installed, with the `svn` command available in `PATH`.
- The action uses SVN's non-interactive mode and does not cache authentication credentials.
- Passwords are sent through standard input instead of command-line arguments.
- An existing SVN working copy is updated only when its repository root matches the supplied `repository`.
- A non-empty directory that is not an SVN working copy is not removed or overwritten.
- The `commit` command automatically schedules missing versioned files for deletion and adds new files before committing.
- Certificate verification remains enabled by default. Only explicitly listed failures are trusted.

## License

[MIT](LICENSE)
