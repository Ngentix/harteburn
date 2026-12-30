# Team charter

For a design partner's owner: the person who decides what your team builds. You will put a one-page charter in your repo, then start your first piece of work under it. Plan for an hour.

**What you need:** Claude Code, signed in, and Node.js on your computer (`node -v` prints a version), a git repo, and the HarteBurn plugin (step 2 installs it). You need no license, no architecture pages and no architecture summary.

**What the charter does:** it writes down who decides what, what "done" means, and that the person who built a piece does not approve it.

**What it does not do:** stop anyone. **Nothing enforces who approves yet.** A builder can still change what "done" means without asking, so step 7 has you check. It is not an audit record. Do not log in with a Team key for this: Team seats are not active yet, and the board would refuse every change to a Done line.

## Set it up

1. Write down the time.
2. Install the plugin. In a terminal:

   ```
   claude plugin marketplace add Ngentix/harteburn
   claude plugin install harteburn@ngentix
   ```

   If something goes wrong, see [Install](install.md).
3. Start a new session in your repo, in Claude Code, and paste this:

````
Set up our team charter. During this setup, commit nothing until I say so.

1. Copy templates/charter.md from the installed HarteBurn plugin to docs/charter.md. The plugin is the folder that holds scripts/board-md.mjs: HarteBurn's session-start note gives that file's full path. Use only the path that note gives, never a copy inside this repo; if the note gives none, stop and tell me. If docs/charter.md exists, stop and tell me.
2. Ask me for each blank in it, one at a time, and fill it in. Leave the blanks in the approval line: you fill those in only after I approve the charter.
3. In docs/_house-rules.md (create it if it is missing, and keep what is there), add these. Ask me who our product serves and how often we release:
   - Personas: each person our product serves, one clause each
   - Release cadence: per slice (each proven piece releases alone), train 3h (proven work waits 3 hours at most), or bundle (release when I say)
4. Add this table to the end of docs/_house-rules.md. If that heading is already there, add only the rows it lacks. Add every dependency manifest, lockfile, package-manager config, git hook, CI file, container, infrastructure or deploy file (such as a Dockerfile or Terraform), and agent instruction file (such as AGENTS.md) this repo has, at any depth, that no row matches: each by its exact path, never with `**` (a `**` row also reads installed packages, and the board then refuses). Then ask me which folders hold login, permissions, payments and public endpoints, and add a row for each, written `folder/**` (a bare `folder/` matches nothing). Name the source folder, such as `api/src/**`, never one that holds installed packages or build output.

## Security-domain paths

| code path | what crosses |
|---|---|
| `docs/charter.md`, `docs/first-piece.md`, `docs/_house-rules.md` | who decides what, and the rules every agent reads |
| `.claude/**`, `**/.claude/**`, `CLAUDE.md`, `**/CLAUDE.md`, `CLAUDE.local.md`, `**/CLAUDE.local.md`, `.mcp.json`, `**/.mcp.json`, `AGENTS.md` | what an agent loads in every session |
| `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `requirements*.txt`, `pyproject.toml`, `uv.lock`, `poetry.lock`, `Pipfile`, `Pipfile.lock`, `Gemfile`, `Gemfile.lock`, `go.mod`, `go.sum`, `Cargo.toml`, `Cargo.lock`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `composer.json`, `composer.lock`, `.npmrc`, `.yarnrc.yml` | the packages we depend on, and where they come from |
| `.github/**`, `.gitlab-ci.yml`, `.circleci/**`, `Jenkinsfile`, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `.husky/**` | CI, which runs with the repo's secrets, and git hooks |

5. Show me both files.
````

4. Read both files. When they are right, tell Claude to commit them.
5. Ask Claude to show you that commit and its id, and read it. Claude then asks you "Approve this charter at commit `<id>`?", with the answers Go and Not yet. Choose Go when the charter is right: Claude fills in the approval line at the end of `docs/charter.md` with your name, the date and that commit's id, commits it, and shows you that commit. Not yet writes nothing; tell Claude what to change.
6. Run `/harteburn:frame` with the first thing you want built. It ends with questions for you: answer its questions first. "I don't know, you choose" is a fine answer. Then ask Claude to show you the Done lines again. When you agree with them, tell Claude: "Save the Done lines, word for word, in `docs/first-piece.md`, commit it, and show me the commit's id." Write that id under the approval line in `docs/charter.md` and tell Claude to commit it. Frame ends by asking you the Go question; choose Go.

   The go is a record that you agreed, and it blocks nothing. It is kept on this computer. Only your own click on the Go question is recorded: the same words in an agent's reply, in a file or in a message you send are not.

Your setup time runs from the time you wrote down to the time of the commit that saved `docs/first-piece.md`, which git stamps. This prints it in your local time, with the id of the commit that saved `docs/first-piece.md`:

```
git show -s --format=%cd --date=local <id>
```

The board's beat times are not used: Claude types those beat times, and they can be wrong.

## After the first piece

7. Ask Claude for the Prover's verdict: proven, "proven, gaps to pin" (it works; a test needs strengthening), or defect (also called dispelled). Then compare the Done lines on the board with the ones you agreed to: ask Claude to run `git show <id>:docs/first-piece.md` with the id you wrote down. Under the approval line in `docs/charter.md`, write match or mismatch, and the date.

One check the board does make: a piece that changes a file in the Security-domain paths table is not Done until HarteBurn's Security role says it holds, or you accept the risk. The table lists the files you have today: when a piece adds a dependency, package-manager, git hook, CI, container, infrastructure, deploy or agent instruction file (such as `AGENTS.md`), or a new folder of that kind of code, add its row in the same commit.
