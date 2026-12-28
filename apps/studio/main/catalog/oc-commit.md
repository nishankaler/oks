Prepare a commit. Commit or push only when the user explicitly asks for the corresponding action.

Use `type(scope): summary` with one of these types: `feat`, `fix`, `docs`, `chore`, `refactor`, or `test`. The scope is optional.

prefer to explain WHY something was done from an end user perspective instead of
WHAT was done.

do not do generic messages like "improved agent experience" be very specific
about what user facing changes were made

if there are conflicts DO NOT FIX THEM. notify me and I will fix them

## GIT DIFF

Inspect with `git diff`

## GIT DIFF --cached

Inspect with `git diff --cached`

## GIT STATUS --short

Inspect with `git status --short`
