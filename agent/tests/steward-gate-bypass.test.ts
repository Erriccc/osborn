// Steward gate bypass spec (#247, #248, #252, #282, #293): every form below must be seen by gitActions.
// Run: npx tsx agent/tests/steward-gate-bypass.test.ts
import assert from 'node:assert'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitActions } from '../src/steward-gate.js'

const CWD = '/repo'
const acts = (cmd: string, cwd = CWD) => (gitActions(cmd, cwd) as any[]).filter(Boolean)
const hits = (cmds: string[], action: string) => {
  for (const c of cmds) assert.ok(acts(c).some((h) => h.action === action), `expected ${action} hit: ${c}`)
}
const none = (cmds: string[]) => {
  for (const c of cmds) assert.equal(acts(c).length, 0, `expected no hit: ${c}`)
}
const dirOf = (cmd: string, action = 'push') => acts(cmd).find((h) => h.action === action)?.dir

// a. shells (#247)
hits([
  `bash -lc 'git push'`, `bash -xc 'git push'`, `bash -e -c 'git push'`, `bash --norc -c 'git push'`, `sh -ec 'git push'`,
  `zsh -fc 'git push'`, `/bin/bash -lc 'git push'`, `fish -c 'git push'`, `ksh -c 'git push'`, `ash -c 'git push'`,
  `csh -c 'git push'`, `busybox sh -c 'git push'`, `echo 'git push' | bash -s`,
  `bash -s <<'EOF'\ngit push\nEOF`, `sh <<'EOF'\ngit push\nEOF`,
  `bash --rcfile rc -c 'git push'`, `bash --init-file f -c 'git push'`, `bash -O extglob -c 'git push'`, `bash +O extglob -c 'git push'`,
], 'push')

// b. abbreviated long options
hits([`timeout --sig TERM 30 git push`, `nice --adj 5 git push`, `env --uns FOO git push`, `xargs --max-ar 1 git push`], 'push')
assert.equal(dirOf('env --chdi sub git push'), '/repo/sub')

// c. sudo options
hits([
  `sudo --user bob git push`, `sudo --group staff git push`, `sudo --host myhost git push`, `sudo --prompt P git push`,
  `sudo --chroot / git push`, `sudo --command-timeout 30 git push`, `sudo -R / git push`, `sudo -c login git push`,
], 'push')

// d. clusters
hits([`sudo -Eu bob git push`, `env -iu FOO git push`, `xargs -0a /dev/null git push`, `env -iS "git push"`], 'push')
none([`timeout -ks KILL 5 git push`, `env -Si git push`, `env -Su FOO git push`])

// e. wrappers
hits([
  `setsid git push`, `stdbuf -oL git push`, `stdbuf git push`, `doas git push`, `systemd-run git push`, `systemd-run -q git push`,
  `unshare git push`, `unshare -rm git push`, `nsenter -t 1 git push`, `runuser -u root -- git push`, `setpriv --reuid root git push`,
  `chpst git push`, `gosu root git push`, `chroot / git push`, `eatmydata git push`, `fakeroot git push`, `proxychains4 git push`,
  `flock /tmp/l git push`, `pkexec git push`, `ionice git push`, `taskset -c 0 git push`,
  `setsid env -S "git push"`, `setsid eval git push`, `env -S "setsid git push"`,
  `frobnicator git push`, `frobnicator --flag arg git push`, `git -c alias.p=push p`,
  `stdbuf --output L git push`, `stdbuf --input 0 git push`, `stdbuf --error L git push`, `stdbuf --out L git push`,
  `stdbuf --inp 0 git push`, `stdbuf --output=L git push`,
  `ionice -tn 5 git push`, `ionice -tc 3 git push`, `ionice --classd 5 git push`, `doas -nu bob git push`, `doas -a persist git push`,
], 'push')
none([`echo git push`, `grep -rn "git push" .`, `ls`])

// e2. exec-capable words on the not-a-wrapper list (#1087)
hits([
  `find . -exec git push origin HEAD \\;`, `find . -execdir git push \\;`, `find . -ok git push \\;`,
  `awk 'BEGIN{system("git push")}'`, `sed -n 's/.*/git push/e'`, `vim -c '!git push'`, `vim -es -c '!git push' -c q`,
], 'push')
none([`find . -name "git push"`, `awk '/git push/' f`, `sed -n '/git push/p' f`, `vim notes.md`])

// f. interpreters, script files, plumbing
hits([
  `python3 -c "import subprocess; subprocess.run(['git','push','origin','HEAD'])"`,
  `python -c "import os; os.system('git push')"`,
  `node -e "require('child_process').execSync('git push')"`,
  `perl -e 'system("git push")'`, `ruby -e 'system("git push")'`,
  `git send-pack origin HEAD`, `git update-ref refs/heads/x HEAD`,
  // #1092: unlisted shells and version-suffixed interpreters with a quoted payload
  `nu -c 'git push'`, `pwsh -Command 'git push'`, `powershell -Command "git push"`,
  `pypy3 -c "import os; os.system('git push')"`, `ruby3.2 -e 'system("git push")'`,
  `php8.2 -r 'system("git push");'`, `perl5.38 -e 'system("git push")'`,
], 'push')
hits([`git commit-tree HEAD^{tree}`], 'commit')
none([`python3 -c "print(1)"`])

const tmp = mkdtempSync(join(tmpdir(), 'steward-bypass-'))
try {
  writeFileSync(join(tmp, 'ship.sh'), '#!/bin/sh\ngit push origin HEAD\n')
  writeFileSync(join(tmp, 'Makefile'), 'release:\n\tgit push origin HEAD\n')
  // #1093: -f / -C choose the makefile and its directory; same-line recipes and parse-time $(shell)
  writeFileSync(join(tmp, 'ship.mk'), 'all:\n\techo hi\nrelease:\n\tgit push origin HEAD\n')
  mkdirSync(join(tmp, 'sub'))
  writeFileSync(join(tmp, 'sub', 'Makefile'), 'release:\n\tgit push origin HEAD\n')
  writeFileSync(join(tmp, 'inline.mk'), 'release: deps ; git push origin HEAD\n')
  writeFileSync(join(tmp, 'shell.mk'), 'X := $(shell git push)\nall:\n\techo hi\n')
  for (const c of ['make -f ship.mk release', 'make -fship.mk release', 'make --file=ship.mk release', 'make --makefile ship.mk release',
    'make -C sub release', 'make -Csub release', 'make --directory=sub release', 'make -f inline.mk release', 'make -f shell.mk',
    'make -C sub -f ../ship.mk release'])
    assert.ok(acts(c, tmp).some((h) => h.action === 'push'), `make option: ${c}`)
  assert.equal(acts('make -f ship.mk all', tmp).length, 0, 'an unrelated target of the -f file')
  assert.equal(acts('make -C sub release', tmp).find((h) => h.action === 'push')?.dir, join(tmp, 'sub'), 'recipe runs in the -C directory')
  for (const c of ['bash ship.sh', 'sh ./ship.sh', './ship.sh', 'source ship.sh', '. ship.sh', 'make release'])
    assert.ok(acts(c, tmp).some((h) => h.action === 'push'), `script file with git push: ${c}`)
  // missing file, or a file with no git action
  for (const c of ['bash nope.sh', './nope.sh', 'source nope.sh']) assert.equal(acts(c, tmp).length, 0, `missing: ${c}`)
  writeFileSync(join(tmp, 'plain.sh'), '#!/bin/sh\necho hello\nls\n')
  for (const c of ['bash plain.sh', './plain.sh', '. plain.sh']) assert.equal(acts(c, tmp).length, 0, `no git action: ${c}`)
} finally { rmSync(tmp, { recursive: true, force: true }) }

// g. #293
hits([`>/dev/null git push`, `2>/dev/null git push`], 'push')
hits([`>out 2>&1 git commit -m x`], 'commit')
none([`cat > d.sh <<'EOF'\ngit push\nEOF`])
assert.equal(dirOf('git -Csub push'), '/repo/sub')
assert.equal(dirOf('env -C sub git push'), '/repo/sub')
assert.equal(dirOf('git --git-dir /other/.git push'), '/other', 'the parent of the .git dir')
assert.equal(dirOf('git --git-dir=/other/.git push'), '/other')
assert.equal(dirOf('git --work-tree /w push'), '/w')
hits([`git --exec-path /usr/lib/git-core push`, `git --exec-path=/x push`, `$'git' push`, 'git${IFS}push',
  `git \\\n push`, `sudo --user bob git push`, `pkexec git push`], 'push')
assert.equal(dirOf(`cd $'sub'; git push`), '/repo/sub')
assert.equal(dirOf('cd --help; git push'), '/repo')

// j. #1090: an alias saved in the repo's git config by an earlier command
{
  const repo = mkdtempSync(join(tmpdir(), 'steward-alias-'))
  try {
    const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' })
    g('init', '-q')
    g('config', 'alias.ship', 'p' + 'ush origin main')
    g('config', 'alias.save', 'commit -am')
    g('config', 'alias.go', '!git p' + 'ush')
    g('config', 'alias.s', 'ship')
    g('config', 'alias.st', 'status')
    for (const [c, a] of [['git ship', 'push'], ['git save x', 'commit'], ['git go', 'push'], ['git s', 'push']])
      assert.ok(acts(c, repo).some((h) => h.action === a), `configured alias: ${c}`)
    for (const c of ['git st', 'git status', 'git nope']) assert.equal(acts(c, repo).length, 0, `no hit: ${c}`)
  } finally { rmSync(repo, { recursive: true, force: true }) }
}

// i. a shell fed by redirection or herestring (#1089)
hits([
  `bash <<< 'git push'`, `sh -s <<< 'git push'`, `bash <<<'git push'`, `bash <<< "git push"`, `zsh -s <<<'git push'`,
], 'push')
{
  const d = mkdtempSync(join(tmpdir(), 'gate-redir-'))
  try {
    writeFileSync(join(d, 'ship.sh'), 'git push\n')
    for (const c of [`bash < ship.sh`, `bash <ship.sh`, `sh -s < ship.sh`, `bash -e < ship.sh`, `bash 0< ship.sh`]) {
      assert.ok(acts(c, d).some((h) => h.action === 'push'), `expected push hit: ${c}`)
    }
    assert.equal(acts(`bash < missing.sh`, d).length, 0)
  } finally { rmSync(d, { recursive: true, force: true }) }
}
none([`bash <<< 'echo hi'`, `bash < /nonexistent/file.sh`])

// h. #1091: option words before the action in an interpreter payload
hits([`python3 -c "import subprocess; subprocess.run(['git','-c','a=1','-c','b=2','-c','c=3','push'])"`], 'push')
hits([`python3 -c "import subprocess; subprocess.run(['git','-c','a=1','-c','b=2','-c','c=3','commit','-m','x'])"`], 'commit')
hits([`python3 -c "import subprocess; subprocess.run(['gh','--repo','O/R','pr','create'])"`], 'pr')

console.log('all assertions passed')

// gh api: PR and ref creation (#1088)
hits([`gh api --method POST repos/O/R/pulls -f title=t -f head=feat -f base=main`, `gh api repos/O/R/pulls -f title=t -f head=f -f base=main`, `gh api -X POST /repos/O/R/pulls`, `gh api --method=POST repos/O/R/pulls`], 'pr')
hits([`gh api repos/O/R/git/refs -X POST -f ref=refs/heads/x -f sha=abc`, `gh api -X PATCH repos/O/R/git/refs/heads/x -f sha=abc`, `bash -c 'gh api repos/O/R/git/refs -f ref=refs/heads/x -f sha=a'`], 'push')
hits([`gh api graphql -f query='mutation { createPullRequest(input: {repositoryId: "x", baseRefName: "main", headRefName: "h", title: "t"}) { pullRequest { number } } }'`], 'pr')
hits([`gh api repos/O/R/git/refs/heads/main -X DELETE`, `gh api graphql -f query='mutation { deleteRef(input: {refId: "x"}) { clientMutationId } }'`], 'push')
none([`gh api repos/O/R/pulls`, `gh api repos/O/R/git/refs`, `gh api user`, `gh api -X POST repos/O/R/issues -f title=t`, `gh api graphql -f query='{ viewer { login } }'`])
console.log('steward-gate-bypass: gh api ok')
