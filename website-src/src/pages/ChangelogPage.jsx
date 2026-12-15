/**
 * Changelog page. Ported from the legacy `renderChangelogPage()` in
 * website/index.html.  Entries are expressed as data + JSX fragments
 * so inline markup (code / link / strong) stays author-friendly.
 */

const REPO = "https://github.com/luongnv89/asm";

function pr(n) {
  return (
    <a
      href={`${REPO}/pull/${n}`}
      target="_blank"
      rel="noopener noreferrer"
    >{`#${n}`}</a>
  );
}
function issue(n) {
  return (
    <a
      href={`${REPO}/issues/${n}`}
      target="_blank"
      rel="noopener noreferrer"
    >{`#${n}`}</a>
  );
}

const ENTRIES = [
  {
    version: "2.28.0",
    date: "2026-12-13",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm install</code> and <code>asm update</code> copy the source
            repository&apos;s licence file into an installed skill whose folder
            has none, byte for byte: the file <code>asm eval</code> credits on
            the source, or nothing. <code>--json</code> names it in{" "}
            <code>licenseCarried</code>, or says why not in{" "}
            <code>licenseNotCarried</code>. <code>--library</code> installs and
            a skill folder that is a link carry nothing. {pr(1016)}
          </>,
          <>
            The install preview flags dangerous instructions in every file: a
            download piped into a shell, process substitution, a downloaded file
            that is then run, <code>base64 -d | sh</code>, reverse shells, and
            curl or wget uploads. <code>asm audit security</code> checks them in
            code files and in <code>SKILL.md</code>, so a skill&apos;s verdict
            can become WARNING, or DANGEROUS when it also has network access,
            and DANGEROUS blocks <code>asm update</code> and{" "}
            <code>asm publish</code>. Plain-language instructions and several
            other shapes are not flagged in <code>SKILL.md</code>; the changelog
            lists them. {pr(1002)}
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            v2.25.0, v2.26.0 and v2.27.0 were never published to npm, so on npm
            this is the first update since 2.24.0 and also brings everything in
            2.27.0, 2.26.0 and 2.25.0 below. It also includes {pr(752)}, which
            the npm 2.24.0 package missed because it was packed from an old
            build. {pr(916)}, in 2.26.0, makes <code>npm publish</code> from the
            repo folder refuse a build of another version. A plain{" "}
            <code>npm pack</code>, <code>npm publish --ignore-scripts</code> and
            publishing a <code>.tgz</code> file skip that check, and it compares
            versions only.
          </>,
          <>
            <code>asm eval</code>&apos;s context-efficiency length points fall
            on a slope from 4 at 1,500 words to 0 at 4,500 words, instead of
            dropping at 1,500 and 3,000. Length points for bodies from 1,501 to
            4,499 words go up (except at exactly 3,000), and no score is lower
            on context-efficiency than in 2.27.0. {pr(1007)} {pr(1017)}
          </>,
          <>
            A copy asm installed into a linked provider folder (a dotfiles or
            stow <code>~/.claude</code>) can no longer be reinstalled, updated
            or uninstalled by asm: delete it by hand, then install it again, or
            run <code>asm uninstall</code> to forget its lock entry. {pr(1022)}{" "}
            {pr(1026)}
          </>,
          <>
            <code>asm eval</code> lints a skill&apos;s scripts in parallel, and
            the CLI loads each command only when it runs. {pr(1009)}
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            With a provider&apos;s skills folder linked to your own skills (
            <code>.claude/skills -&gt; ../skills</code>),{" "}
            <code>asm install</code> no longer deletes the source when it is the
            install target, and <code>asm install -f</code>,{" "}
            <code>asm update</code>, <code>asm import</code>,{" "}
            <code>asm uninstall</code> and <code>asm link -f</code> refuse to
            delete or replace a real folder reached through that link, say where
            it really lives, and report it as an error (the TUI removes nothing
            but does not say so). Not covered: a folder swapped for a link while
            asm runs, and <code>npx skills add</code> under{" "}
            <code>--method vercel</code>, which runs before asm&apos;s check.
            Windows is not tested in CI; the changelog lists every limit. This
            is the fix pinned issue {issue(1023)} waits for. {pr(1020)}{" "}
            {pr(1022)} {pr(1026)}
          </>,
          <>
            A link that leads out of a skill folder, such as{" "}
            <code>LICENSE -&gt; /etc/passwd</code>, is no longer copied into the
            installed skill; the preview and <code>--json</code> name it as
            dropped. {pr(1020)}
          </>,
          <>
            The install preview no longer rates a documentation-only skill High
            Risk for a <code>```bash</code> fence line. {pr(1002)}
          </>,
          <>
            Fifteen edge-case bugs found while checking the code&apos;s
            invariants are fixed, among them a skill named{" "}
            <code>__proto__</code> or <code>constructor</code> mishandled in the
            disable state, which is now written atomically, and a PII check that
            skipped the text between two <code>---</code> lines. {pr(1010)}
          </>,
          <>
            The CI dependency audit no longer allowlists any advisory.{" "}
            {pr(1018)}
          </>,
        ],
      },
    ],
  },
  {
    version: "2.27.0",
    date: "2026-12-04",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm sync &lt;host&gt;</code> compares your skills with another
            machine&apos;s over your own SSH setup and installs the ones you
            pick there, through that machine&apos;s asm, so its security audit
            runs and its lockfile records the source; that install proceeds past
            audit warnings, high-risk ones included, and asm sync does not show
            its verdict. <code>--dry-run</code> changes nothing on either
            machine.
          </>,
          <>
            <code>asm eval</code> finds a skill&apos;s eval cases in its docs
            folder, <code>&lt;skill&gt;-docs/evals/evals.json</code> or{" "}
            <code>meta/&lt;skill&gt;/evals/evals.json</code>, and says which
            file it used. That one file outside the skill folder is read through
            checked, real folders only. Off Linux, or where <code>/proc</code>{" "}
            is denied or its fd entries are not links, only two path checks
            guard the read, so a writer racing the scan in the folder above can
            make asm count an outside <code>evals.json</code> (its case counts,
            never its text). See <code>docs/security/symlink-rule.md</code>.
          </>,
          <>
            <code>asm eval trace</code> reads an agent transcript and shows the
            skills and files that loaded, and eval cases can list what should
            load (<code>expected_loads</code>) so <code>asm eval</code> reports
            routing coverage. New advisory checks flag on-demand files{" "}
            <code>SKILL.md</code> never cites, weak procedures and non-portable
            paths. None of these change a score.
          </>,
          <>
            <code>asm update &lt;name&gt; --rollback</code> goes back to the
            commit a skill had before its last update, <code>asm papercut</code>{" "}
            keeps local notes about friction with a skill, and a skill can mark
            itself deprecated or replaced by another.
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            v2.25.0 and v2.26.0 were never published to npm, so on npm this is
            the first update since 2.24.0 and also brings everything in 2.26.0
            and 2.25.0 below. It also includes {pr(752)}, which the npm 2.24.0
            package missed because it was packed from an old build. {pr(916)},
            in 2.26.0, makes <code>npm publish</code> from the repo folder
            refuse a build of another version. A plain <code>npm pack</code>,{" "}
            <code>npm publish --ignore-scripts</code> and publishing a{" "}
            <code>.tgz</code> file skip that check, and it compares versions
            only.
          </>,
          <>
            <code>--dry-run</code> now works only with <code>asm sync</code>,{" "}
            <code>asm publish</code>, <code>asm eval --fix</code> and{" "}
            <code>asm deps cleanup</code>. Any other command stops with an error
            and changes nothing; before, <code>install</code>,{" "}
            <code>uninstall</code>, <code>update</code> and <code>import</code>{" "}
            ran for real. A flag such as <code>-p</code> or <code>-s</code> that
            a command changing skills would ignore is refused the same way.
          </>,
          <>
            <code>-p all</code> installs only to the agents asm detects on this
            machine; <code>--all-enabled</code> keeps the old behaviour.
          </>,
          <>
            skill-creator 2.5.0 keeps only what the agent needs in a skill
            folder: docs and evals move to a <code>&lt;skill&gt;-docs/</code>{" "}
            folder beside it, which asm&apos;s discovery skips instead of
            listing it as a skill. asm&apos;s own skills moved theirs.
          </>,
          <>
            The &quot;verified&quot; badge is now &quot;basic checks&quot;,
            which is what it always meant. Some scores move: a collection&apos;s
            LICENSE counts when there is no <code>.git</code>, and very long
            skill bodies or missing cited files lower the skill-best-practice
            check.
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            <code>asm import</code> installs only folders, regular files and
            in-folder relative links, refuses a skill holding anything else, and
            its diff no longer reads or prints files outside the folder.{" "}
            <code>asm import --force</code> no longer loses the new install when
            the old one holds a read-only folder. See{" "}
            <code>docs/security/symlink-rule.md</code> for the limits that
            remain.
          </>,
          <>
            <code>asm eval</code>&apos;s PII, uncited-file and Python-error
            checks, and <code>asm papercut</code>&apos;s home scrub, now run in
            linear time, so the crafted inputs that stalled them for minutes
            finish in seconds.
          </>,
          <>
            <code>asm eval &lt;skill&gt;/SKILL.md</code> scores the skill&apos;s
            folder, <code>asm update --json</code> prints an error when it
            fails, and <code>init</code>, <code>link</code> and{" "}
            <code>activate</code> work with <code>-p all</code> again.
          </>,
          <>
            Dependency advisories in <code>ws</code> and the website&apos;s{" "}
            <code>react-router</code> are fixed.
          </>,
        ],
      },
    ],
  },
  {
    version: "2.26.0",
    date: "2026-11-30",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm audit security</code> now flags the MCP servers and hooks
            a skill ships, and more hidden ways to run code: indirect{" "}
            <code>eval</code>, code passed to timers as a string,{" "}
            <code>curl … | sh</code>, and invisible Unicode that reorders text.
            More skills get a warning, and <code>asm update</code> and{" "}
            <code>asm publish</code> hold the riskiest ones.
          </>,
          <>
            <code>asm inspect ./folder</code> reads a skill folder that is not
            installed, and <code>asm outdated</code> shows skill versions and no
            longer reports a skill as outdated when only other parts of its
            repository changed.
          </>,
          <>
            <code>asm doctor</code> warns when git is older than 2.28, and{" "}
            <code>asm index ingest</code> gains <code>--exclude</code>.
          </>,
          <>
            Two new catalog sources: 32 marketing skills from
            boringmarketer/boring-marketing-skills, and the <code>ui-sdk</code>{" "}
            skill from vercel-labs/ui.
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            v2.25.0 was never published to npm, so on npm this is the first
            update since 2.24.0 and also brings everything in 2.25.0 below. It
            also includes {pr(752)}, which the npm 2.24.0 package missed because
            it was packed from an old build; {pr(916)} now stops a package being
            packed or published from a build of another version.
          </>,
          <>The skill catalog now lists 7,298 skills from 88 repositories.</>,
          <>
            <code>asm update</code> now exits with an error when a skill&apos;s
            source cannot be reached, in every output mode, including{" "}
            <code>--json</code> and <code>--machine</code>, and keeps a skill
            whose <code>SKILL.md</code> is gone upstream instead of replacing
            it.
          </>,
          <>
            Skill scores no longer drop when a script linter such as{" "}
            <code>shellcheck</code> is not installed: that check is skipped.
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Hooks a cloned repository ships no longer run, whatever your{" "}
            <code>core.hooksPath</code>, and, on every platform but Windows, asm
            starts git, gh, npm and linters only from absolute <code>PATH</code>{" "}
            entries. Hook commands defined in your own git config can still run
            in a clone in two cases: on git 2.54, which lacks the switch asm
            uses to turn them off, and when your config names a hook after a git
            event (such as <code>hook.post-checkout.command</code>), because git
            then uses that event&apos;s switch for that one hook and your other
            config hooks for the event still run. See{" "}
            <code>docs/security/symlink-rule.md</code>.
          </>,
          <>
            A skill whose <code>SKILL.md</code> links to a file outside its
            folder is refused at install and never read, and{" "}
            <code>asm eval</code> no longer reads files a skill links to outside
            its folder.
          </>,
          <>
            Hidden control characters and text-reordering Unicode in skill names
            and descriptions are shown as <code>?</code> instead of changing
            what your terminal displays.
          </>,
          <>
            Disabling a skill in one project no longer affects the same skill in
            another project, internal links inside a skill keep working after
            install and update, and every predefined bundle installs again.
          </>,
        ],
      },
    ],
  },
  {
    version: "2.25.0",
    date: "2026-11-06",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Check a skill for security risks before you install it: point{" "}
            <code>asm audit security</code> at a local skill folder, or a folder
            of skills, and it checks each one in place without installing or
            running anything.
          </>,
          <>
            Turn skill quality into a pass or fail check for CI:{" "}
            <code>asm eval --min-score</code> and <code>--min-category</code>{" "}
            mark each skill PASS or FAIL and exit with an error when any skill
            falls short.
          </>,
          <>
            A new <code>skill-changelog</code> skill writes a skill&apos;s own
            changelog each time its version goes up, and skills made with{" "}
            <code>skill-creator</code> now include a Self-Improve section that
            can suggest one change to fit how you work, applied only if you say
            yes.
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            The skill catalog now lists 7,267 skills from 86 repositories, with
            the latest updates from every indexed source.
          </>,
          <>
            Skill scores give fair credit for licences: a skill that relies on
            its repository&apos;s licence file, declares a private licence, or
            uses a combined licence such as <code>MIT OR Apache-2.0</code> no
            longer fails the licence check, and placeholder addresses such as{" "}
            <code>you@example.com</code> no longer count as personal data.
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Security checks no longer read files that a skill links to outside
            its own folder (for a skill fetched from GitHub, outside its
            repository), closing a way for a skill to make asm show your private
            files, such as <code>~/.env</code>, or hang. A skill with such a
            link now gets a warning: <code>asm update</code> skips it unless you
            add <code>--yes</code> (implied by <code>--machine</code>), and{" "}
            <code>asm publish</code> needs <code>--force</code>.
          </>,
          <>
            Skills that name their author under <code>metadata.author</code> now
            show a creator, and creators show names only, never email addresses.
          </>,
          <>
            <code>asm index overlap</code> runs about eight times faster.
          </>,
        ],
      },
    ],
  },
  {
    version: "2.24.0",
    date: "2026-10-20",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Browse 10 SEO and marketing skills from a new catalog source, for
            running SEO on a daily schedule, ranking a key page fast, rewriting
            page titles, refreshing blog posts, writing sales copy,
            understanding your customers, and transcribing videos.
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            The skill catalog now lists nearly 7,000 skills from 86
            repositories, with the latest updates from every indexed source.
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Installing a skill no longer runs the setup scripts that come with
            it, closing a way for an untrusted skill to run its own code on your
            computer the moment you install it. If a skill you trust has helper
            packages that need a build step during setup, run{" "}
            <code>npm rebuild</code> in that skill&apos;s <code>scripts</code>{" "}
            folder after installing it.
          </>,
        ],
      },
    ],
  },
  {
    version: "2.23.0",
    date: "2026-10-13",
    sections: [
      {
        tag: "added",
        items: [
          <>
            See every skill in your ASM library from the interactive terminal
            app (run <code>asm</code> with no arguments). Skills you have not
            installed in the current scope appear as dimmed rows in the Global
            and Project tabs, and pressing <code>l</code> on one links it into
            the tool you choose.
          </>,
          <>
            Set up a content workflow in one step with{" "}
            <code>asm bundle install content-team</code>, which installs 23
            skills for topic research, writing, visuals, video, sound, and
            social publishing. Set approval rules in your agent before you let
            it schedule or post.
          </>,
          <>
            Browse 36 more skills from four new catalog sources, covering
            article illustrations, cover images, and infographics, editing
            videos with your coding agent, ElevenLabs speech, sound effects, and
            music, and scheduling social posts with Postiz.
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            The skill catalog now lists more than 6,900 skills from 85
            repositories, with the latest updates from every indexed source.
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Skill pages on the website retry automatically when their details
            fail to load. If loading still fails, they explain what went wrong
            and offer a Try again button instead of showing &quot;Failed to
            fetch&quot;.
          </>,
        ],
      },
    ],
  },
  {
    version: "2.22.0",
    date: "2026-10-11",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Find installed skills by partial names or words describing their
            purpose with <code>asm search &lt;query&gt; --fuzzy</code>. See the
            best matches and where they are installed. Add{" "}
            <code>--root &lt;dir&gt;</code> to include projects up to five
            levels below a folder you choose.
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Website pages and catalog data refresh after updates instead of
            staying stuck on stale cached versions. Cached content remains
            available when offline.
          </>,
          <>
            Shared website links have an updated preview image showing 6,700+
            skills, 80+ repositories, and 16 categories once the social platform
            refreshes its cached preview.
          </>,
        ],
      },
    ],
  },
  {
    version: "2.21.0",
    date: "2026-10-06",
    sections: [
      {
        tag: "added",
        items: [
          <>
            The landing page features the bundled <code>find-me-skills</code>{" "}
            and <code>skill-creator</code> skills, each with a copyable{" "}
            <code>asm install</code> command, a catalog link, and its live{" "}
            <code>asm eval</code> score ({issue(733)}, {pr(732)})
          </>,
          <>
            The <code>skill-creator</code> eval viewer records the four human
            understanding checks per run in <code>feedback.json</code>, and the
            grader checks understanding assertions instead of surface compliance
            ({issue(724)}, {pr(723)})
          </>,
          <>
            <code>skill-creator</code> requires clear instructions and
            reviewable outputs: result, evidence, uncertainty, and decision
            contracts ({pr(720)})
          </>,
          <>
            Four new curated sources: <code>google/mantis</code> (21 skills),{" "}
            <code>anthropics/financial-services</code> (64 skills),{" "}
            <code>Tencent/BrowserSkill</code>, and{" "}
            <code>typesafe-ai/skills</code> ({pr(718)}, {pr(714)}, {pr(709)},{" "}
            {pr(708)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            <code>refresh-index</code>, <code>skill-index-updater</code>,{" "}
            <code>skill-install-improved</code>, and <code>find-me-skills</code>{" "}
            meet the skill standard, and <code>refresh-index</code> no longer
            stops on a missing disabled repo and runs <code>preindex</code>{" "}
            under a sandboxed <code>ASM_CONFIG_DIR</code> ({issue(725)},{" "}
            {pr(726)})
          </>,
        ],
      },
      {
        tag: "refactored",
        items: [
          <>
            <code>skill-auto-improver</code> is merged into{" "}
            <code>skill-creator</code> 2.0.0, so created and updated skills
            clear one standard; <code>skills/skill-auto-improver/</code> is
            removed ({issue(721)}, {pr(722)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Six index refreshes grow the catalog from 77 repos / 6,115 skills to
            81 repos / 6,790 skills ({pr(711)}, {pr(712)}, {pr(715)}, {pr(716)},{" "}
            {pr(719)}, {pr(730)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.20.1",
    date: "2026-09-13",
    sections: [
      {
        tag: "fixed",
        items: [
          <>
            <code>asm tag remove</code> reports the applied delta — the{" "}
            <code>Removed tags from</code> message printed the post-state tag
            list, which looked like the wrong tag was removed; it now reads{" "}
            <code>Removed tags from x: a — now: b</code>, and{" "}
            <code>TagUpdateResult</code> gains an <code>applied</code> field for{" "}
            <code>--json</code>/<code>--machine</code> output ({issue(706)},{" "}
            {pr(705)})
          </>,
          <>
            <code>asm activate</code>/<code>deactivate</code> no longer
            hard-require <code>--scope</code> — scope now resolves like{" "}
            <code>install</code>/<code>link</code>: an explicit flag wins,
            non-TTY or <code>-y</code> defaults to <code>global</code>, and a
            TTY shows the picker ({issue(706)}, {pr(705)})
          </>,
          <>
            Bare <code>asm</code> on a non-TTY exits 1 with a friendly message
            before any escape codes are emitted — no more raw ink error dumped
            after entering the alternate screen ({issue(706)}, {pr(705)})
          </>,
          <>
            <code>asm inspect</code> honors local <code>asm tag</code> edits
            like list/search do, and both detail formatters now render tags (
            {issue(706)}, {pr(705)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Refresh indexed skill sources — re-ingested all enabled repos in{" "}
            <code>data/skill-index-resources.json</code> (77 updated, 0
            unchanged, 0 failed, 0 skipped) ({pr(707)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.20.0",
    date: "2026-09-12",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Persistent full-directory borrowing on <code>asm get --path</code> —
            ephemeral callers now receive the whole skill directory (supporting
            scripts, templates, references, and binary assets) instead of just
            the SKILL.md body, with explicit cleanup via the new{" "}
            <code>asm cleanup &lt;borrowed-path&gt;</code> command that only
            removes ASM-owned borrows ({issue(654)}, {pr(655)})
          </>,
          <>
            TUI message-honesty pass — a search-emptied list now says{" "}
            <code>no matches for &quot;&lt;query&gt;&quot;</code> instead of the
            misleading <code>(no skills found)</code>, the <code>?</code> help
            panel gains a legend explaining the <code>~</code> /{" "}
            <code>→link</code> / <code>dir</code> and invoke glyphs,{" "}
            <code>q</code> in the config view now discards unsaved toggles (
            <code>Esc</code> still saves and closes), and the editor key is
            labeled honestly as <code>Edit file & exit</code> ({issue(679)},{" "}
            {pr(701)})
          </>,
        ],
      },
      {
        tag: "performance",
        items: [
          <>
            O(1) realPath dedupe in the auditor and four-way concurrent{" "}
            <code>asm library update --all</code> ({issue(680)}, {pr(704)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Parse shellcheck&apos;s <code>json1</code> report from stdout in the
            evaluator — findings were read from stderr, so every shell-script
            lint result collapsed into a generic exit-code warning and
            file/line/severity never surfaced ({issue(663)}, {pr(688)})
          </>,
          <>
            Verify security-workflow tool downloads — gitleaks and trivy
            tarballs now pass a pinned SHA256 check before extraction and
            semgrep is pinned with a Renovate bump path ({issue(665)}, {pr(689)}
            )
          </>,
          <>
            Turn the load-bearing <code>patch-ts6.cjs</code> workaround&apos;s
            silent skip into a loud failure via a new <code>--check</code>{" "}
            tripwire across all CI call sites — its eventual removal is tracked
            in {issue(699)} ({issue(676)}, {pr(700)})
          </>,
          <>
            Run the three orphaned e2e files — registry plus both TUI suites —
            in the <code>e2e-node</code> CI leg so they no longer only run
            locally ({issue(660)}, {pr(684)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Eliminate every <code>any</code> from product source — 53 sites
            across 26 files, mostly <code>catch</code> bindings now narrowed
            through a shared <code>errorMessage(err: unknown)</code> helper (
            {issue(675)}, {pr(698)})
          </>,
          <>
            Split the six &gt;900-line modules into focused units behind
            behavior-preserving facades, and split the 7,567-line{" "}
            <code>cli.test.ts</code> into per-command groups ({issue(677)},{" "}
            {pr(703)}, {issue(678)}, {pr(702)})
          </>,
          <>
            Make the CLI commands layer coverage-visible and re-baseline, and
            cover evaluator batch-fix and detail-failure paths ({issue(673)},{" "}
            {pr(695)}, {issue(674)}, {pr(697)})
          </>,
          <>
            Add Node 26 to all CI test matrices and bump dependencies — vitest
            4→5 (clearing GHSA-82fw-gwwq-j7x9), @vitejs/plugin-react 4→6,
            globals v17, lucide-react v1, jsdom v30, tailwind-merge v3 (
            {issue(666)}, {pr(691)}, {issue(662)}, {pr(687)}, {issue(664)},{" "}
            {pr(690)})
          </>,
        ],
      },
      {
        tag: "docs",
        items: [
          <>
            Sync docs with shipped code — ARCHITECTURE.md aligned to the{" "}
            <code>commands/</code> layout, stale agent-docs and recorded
            environment facts corrected, CI moderate-advisory policy documented
            ({pr(682)}, {pr(683)}, {pr(685)}, {pr(686)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.19.0",
    date: "2026-09-09",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Catalog storefront redesign — skills and bundles list as a browsable
            shop with card-led layout ({pr(596)}), popularity sort diversified
            across repos ({pr(599)}, {pr(627)}), and a per-repo detail page
            listing every indexed skill ({pr(624)})
          </>,
          <>
            Site analytics — Google Analytics ({pr(646)}) and GoatCounter (
            {pr(647)}) page-view tracking
          </>,
          <>
            SEO — indexable static category pages wired into sitemap and{" "}
            <code>llms.txt</code> ({pr(615)})
          </>,
          <>
            One-click bundle download with defaults from the catalog ({pr(628)})
          </>,
          <>
            Three new predefined bundles: <code>marketing</code> ({pr(640)}),{" "}
            <code>software-dev</code> ({pr(639)}), and <code>game-dev</code> (
            {pr(636)}), plus expanded iOS-release bundle matching and a repaired{" "}
            <code>frontend-dev</code> bundle path ({pr(637)}, {pr(638)})
          </>,
          <>
            Interactive tool and scope pickers on{" "}
            <code>asm bundle install</code> ({pr(613)})
          </>,
          <>
            Just-in-time skill dependency install —{" "}
            <code>asm deps discover|acquire|release|cleanup</code> ( {pr(651)})
          </>,
          <>
            Reordered install provider picker with two new providers: Oh My Pi
            and Grok CLI ({pr(618)})
          </>,
          <>
            Index additions: <code>openai/skills</code> and{" "}
            <code>affaan-m/ECC</code> ({pr(650)}),{" "}
            <code>majidmanzarpour/threejs-game-skills</code> ({pr(620)}),{" "}
            <code>DietrichGebert/ponytail</code> ({pr(606)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Resolve the target provider before <code>asm bundle install</code>{" "}
            confirmation ({pr(603)})
          </>,
          <>
            Stop publishing <code>0</code> GitHub stars when star fetch fails (
            {pr(601)})
          </>,
          <>Make bundle install tool/scope pickers discoverable ( {pr(641)})</>,
        ],
      },
    ],
  },
  {
    version: "2.18.0",
    date: "2026-08-28",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Skill tag assignment and catalog tag filtering —{" "}
            <code>asm tag add|remove</code>, <code>--tag</code> on list/search,
            and an AND-match <code>TagFilter</code> on the catalog ({issue(584)}
            , {pr(585)})
          </>,
          <>
            Eleven anti-slop skills from the Charlie Hills rank, with tag
            descriptions in the index ({pr(583)})
          </>,
          <>
            Four curated sources: <code>ComposioHQ/awesome-claude-skills</code>,{" "}
            <code>JuliusBrussee/caveman</code>,{" "}
            <code>multica-ai/andrej-karpathy-skills</code>,{" "}
            <code>ayghri/i-have-adhd</code> ({pr(578)})
          </>,
          <>
            Per-step context delegation in <code>skill-creator</code> and{" "}
            <code>skill-auto-improver</code> ({issue(574)}, {pr(575)})
          </>,
          <>
            Skill-dependency gating and run-stats output on create/improve paths
            ({issue(571)}, {pr(573)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Quote find-me-skills <code>metadata.author</code> so YAML
            frontmatter stays valid
          </>,
          <>Deflake App container view-transition assertions in tests</>,
        ],
      },
    ],
  },
  {
    version: "2.17.0",
    date: "2026-08-25",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Semantic overlap detection for installed skills — extend token-based
            similarity matching to skills already installed across agents (
            {pr(570)})
          </>,
          <>
            Content fingerprints and guarded auto-remove in{" "}
            <code>asm audit</code> — detect unchanged duplicates reliably and
            clean them up safely ({pr(569)})
          </>,
          <>
            Add <code>antithesishq/antithesis-skills</code> to the curated skill
            index ({pr(560)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Resolve all Phase 1 and Phase 2 blockers from the website epic (
            {pr(549)}, {pr(550)})
          </>,
          <>
            Doctor PATH-shadowing recommendation now names the specific shadowed
            binaries ({pr(515)})
          </>,
          <>Exclude documentation files from the security scan ({pr(513)})</>,
          <>
            Use <code>evaluateSkillContentSync</code> in enrich-index so index
            enrichment runs correctly ({pr(512)})
          </>,
        ],
      },
      {
        tag: "performance",
        items: [
          <>
            Phase 3 performance optimizations ({issue(527)}–{issue(532)},{" "}
            {pr(551)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Phase 6 architecture improvements and duplicate-group normalization
            in audit output with version-divergence flags ({pr(554)}, {pr(568)})
          </>,
          <>
            Phase 4 UX polish and Phase 5 accessibility & code quality (
            {pr(552)}, {pr(553)})
          </>,
          <>
            List top authors when stats encounters an unknown author ({pr(514)})
          </>,
        ],
      },
      {
        tag: "docs",
        items: [<>Update epic 516 status — all phases complete ({pr(555)})</>],
      },
    ],
  },
  {
    version: "2.16.0",
    date: "2026-08-21",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Semantic overlap detection for indexed skills — find skills that do
            substantially the same job using token-based similarity ({pr(506)})
          </>,
          <>
            PII detection and script linting in the skill evaluator — flag
            sensitive data and unsafe shell patterns ({pr(505)})
          </>,
          <>
            License verification for indexed skills — ensure valid, compatible
            licenses ({pr(504)})
          </>,
          <>
            Zero-residency skill delivery via <code>asm get</code> — resolve a
            skill through the installed / library / index / registry ladder and
            write its SKILL.md body to stdout without installing ({pr(425)})
          </>,
          <>
            Invocability status and filters — <code>--model-invocable</code> and
            <code>--user-invocable</code> on list/search commands ({pr(430)})
          </>,
          <>
            Resident context cost reporting — understand the token footprint of
            installed skills with <code>asm stats --tokens</code> and residency
            audits ({pr(424)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            TUI loading, error, and refresh feedback states — no more silent
            hangs on slow operations ({pr(501)})
          </>,
          <>
            Close two entry-point consistency gaps in CLI command routing (
            {pr(489)})
          </>,
          <>
            Sandbox the unit test suite away from the host config directory (
            {pr(472)})
          </>,
          <>
            Reject parent segments (<code>../</code>) in remote skill references
            ({pr(428)})
          </>,
        ],
      },
      {
        tag: "performance",
        items: [
          <>
            Parallelize skill updates, ingest pipeline, scanning, and search
            index parsing for faster operations ({pr(412)}, {pr(413)}, {pr(406)}
            , {pr(411)})
          </>,
          <>
            Lazy git commit resolution and memoized index loading ({pr(408)},{" "}
            {pr(498)})
          </>,
        ],
      },
      {
        tag: "refactored",
        items: [
          <>
            Split <code>src/cli.ts</code> into per-command modules ({pr(488)})
          </>,
          <>
            Eliminate all <code>any</code> types from untrusted-input handling (
            {pr(490)})
          </>,
          <>Narrow gitleaks allowlist to specific patterns ({pr(499)})</>,
        ],
      },
      {
        tag: "docs",
        items: [
          <>
            Add AGENTS.md and CLAUDE.md subagent definitions for coding agents (
            {pr(470)}, {pr(468)})
          </>,
          <>Realign README and CONTRIBUTING with shipped code ({pr(502)})</>,
        ],
      },
    ],
  },
  {
    version: "2.14.0",
    date: "2026-07-07",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Cross-tool skill linking on install — when a skill already exists in
            another agent, <code>asm install</code> detects it and offers Link
            (symlink into the target provider) or Reinstall (fresh copy) instead
            of silently duplicating ({issue(322)}, {issue(323)})
          </>,
          <>
            Local library activation lifecycle — <code>asm activate</code>,{" "}
            <code>asm deactivate</code>, and <code>asm library update</code>{" "}
            manage symlinks from your central library into provider skill
            folders without deleting source copies ({issue(320)})
          </>,
          <>
            Website Stats dashboard — per-repo and per-author skill rankings,
            category pie charts, and drill-down author profile pages (
            {issue(344)}, {issue(351)})
          </>,
          <>
            <code>skill-creator</code> v1.13 — exemplar-driven authoring,
            adversarial review pass, eval floor gates, misfire log, and a
            predictability rubric for publish-ready skills ({issue(339)},{" "}
            {issue(332)})
          </>,
          <>
            Add <code>davidondrej/skills</code> and <code>luongnv89/idd</code>{" "}
            to the curated skill index; publish <code>find-me-skills</code> and{" "}
            <code>skill-creator</code> from <code>asm/skills</code> (
            {issue(345)}, {issue(325)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Resolve <code>crossToolLink</code> ReferenceError in{" "}
            <code>inspectSkillForInstall</code> that broke the install prompt (
            {issue(326)})
          </>,
          <>
            Harden library <code>activate --force</code> and skip unchanged
            updates ({issue(327)}, {issue(328)}, {issue(329)})
          </>,
          <>
            Fix <code>skill-creator</code> stale validator pointer and drop{" "}
            <code>SKILL.md.bak</code> artifacts ({issue(341)})
          </>,
          <>
            Run <code>npx</code> via <code>node + npx-cli.js</code> so Vercel
            install works on Windows ({issue(343)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Refresh indexed skill sources — re-ingested all enabled repos in{" "}
            <code>data/skill-index-resources.json</code> ({issue(350)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.13.0",
    date: "2026-06-18",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Marketing landing page at <code>/</code> with hero, problem/solution
            narrative, and install CTAs — skill catalog moves to{" "}
            <code>/skills</code> ({issue(313)})
          </>,
          <>
            iOS Swift skill packs and five top-starred agent skill repositories
            added to the curated index ({issue(315)}, {issue(316)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Raster OG image, trimmed meta description, and noscript hero
            fallback for the marketing site ({issue(314)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.12.0",
    date: "2026-06-17",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Inject live catalog counts into SEO surfaces at build time — skill,
            repo, and category counts were hardcoded and drifted stale across
            the SEO files (<code>index.html</code> meta, <code>llms.txt</code>,{" "}
            <code>og-image.svg</code>). They are now derived from{" "}
            <code>catalog.json</code> at build time via{" "}
            <code>website-src/</code> templates carrying{" "}
            <code>{"{{SKILL_COUNT}}"}</code>/<code>{"{{REPO_COUNT}}"}</code>{" "}
            placeholders, a Vite <code>transformIndexHtml</code> plugin injects
            the counts into <code>index.html</code>, the sitemap{" "}
            <code>lastmod</code> is stamped from the build date, and{" "}
            <code>WebApplication</code> JSON-LD was added. The build fails loud
            on any unresolved placeholder ({issue(309)})
          </>,
          <>
            Fetch the live GitHub star count in the catalog header — the header
            previously showed the build-time star count, which could drift
            between releases. It now fetches the live count from the GitHub API
            on mount and falls back to the static catalog value on error or
            rate-limit; the fetch is non-blocking with{" "}
            <code>AbortController</code> cleanup ({issue(308)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Index both root-level and nested skills — the skill index now
            correctly picks up skills declared at the repo root as well as those
            nested under supported install paths. Also fixes{" "}
            <code>asm install --all</code> duplicate detection to key on the
            install-dir basename instead of the frontmatter <code>name</code>,
            which previously both missed real collisions and raised false
            collisions that blocked valid installs ({issue(305)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Bump the transitive <code>ws</code> dependency 8.20.0 → 8.21.0 to
            clear the high-severity GHSA-58qx-3vcg-4xpx / CVE-2026-45736
            advisory ({issue(305)})
          </>,
          <>
            Refresh indexed skill sources — re-ingested all enabled repos in{" "}
            <code>data/skill-index-resources.json</code> (34 updated, 0
            unchanged, 0 failed, 1 skipped) ({issue(312)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.11.0",
    date: "2026-06-09",
    sections: [
      {
        tag: "added",
        items: [
          <>Support root-level SKILL.md files in skill index entries</>,
          <>
            Add <code>cybersecurity-skills</code> source to the curated skill
            index
          </>,
          <>
            Add <code>badlogic/pi-skills</code> source to the curated skill
            index
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Refresh indexed skill sources — re-ingested all enabled repos in
            <code>data/skill-index-resources.json</code>
          </>,
        ],
      },
    ],
  },
  {
    version: "2.10.0",
    date: "2026-06-03",
    sections: [
      {
        tag: "added",
        items: [
          <>
            New <code>find-me-skills</code> skill — a conversational skill for
            users who have a goal but don&apos;t know which Agent Skills they
            need. It collects intent, confirms the user&apos;s situation,
            queries the live <code>asm</code> catalog (
            <code>asm search --available --json</code>), dedupes and explains
            the matches, lays out a step-by-step path with per-step
            inputs/outputs, and on approval emits an installable BundleManifest
            the user runs with <code>asm bundle install ./file.json</code>. Uses
            the CLI as the runtime discovery surface, so it works on any machine
            — not just the asm repo ({issue(281)})
          </>,
        ],
      },
      {
        tag: "docs",
        items: [
          <>
            Fix the stale landing docs page — correct the Node/npm prerequisite,
            add the <code>pi</code> provider (19), document{" "}
            <code>asm disable</code>/<code>asm enable</code>, and align on the
            canonical <code>author</code> field
          </>,
          <>
            Backfill v2.7.0–v2.9.0 in <code>docs/CHANGELOG.md</code> and refresh
            the README maintained line
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Refresh indexed skill sources — re-ingested all enabled repos in{" "}
            <code>data/skill-index-resources.json</code> (31 updated, 0
            unchanged, 0 failed, 1 skipped) ({issue(299)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.9.0",
    date: "2026-05-29",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm disable &lt;target&gt;</code> /{" "}
            <code>asm enable &lt;target&gt;</code> — curate the active skill set
            without uninstalling, so agents stop accidentally invoking
            unintended or conflicting skills (e.g. two code-review skills, or
            the word &quot;workflow&quot; triggering a workflow skill).
            Disabling renames an instance&apos;s <code>SKILL.md</code> →{" "}
            <code>SKILL.md.disabled</code> so both asm&apos;s scanner and
            external agents stop discovering it; enabling reverses it. Targeting
            supports individual names, wildcards (<code>workflow*</code>,{" "}
            <code>*-review</code>), prefixes (<code>openspec:</code>,{" "}
            <code>asc-</code>), bulk (<code>--all</code>), and{" "}
            <code>--tool</code> / <code>--scope</code> filters. State persists
            in <code>~/.config/agent-skill-manager/skill-state.json</code>.{" "}
            <code>asm list</code> shows disabled instances dimmed with a{" "}
            <code>[disabled]</code> tag ({issue(91)})
          </>,
        ],
      },
      {
        tag: "docs",
        items: [
          <>
            Bump landing-page skill count to 3,400+ in the page, og, and twitter
            meta descriptions (catalog now holds 3,493 skills)
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Remove residual Bun references across the project —{" "}
            <code>install.sh</code> rewritten from Bun to npm; docs (
            <code>DEPLOYMENT.md</code>, <code>DEVELOPMENT.md</code>,{" "}
            <code>CONTRIBUTING.md</code>, <code>prd.md</code>) and the
            bug-report template corrected to Node/npm; skill/agent docs point{" "}
            <code>bun run preindex</code> → <code>npm run preindex</code>;
            vestigial Bun-absence test guards removed. The{" "}
            <code>Bun.spawn</code>/<code>Bun.env</code> patterns in{" "}
            <code>src/security-auditor.ts</code> and{" "}
            <code>src/installer.ts</code> are intentionally kept as detection
            vocabulary for auditing third-party skills. Also corrected stale{" "}
            <code>@opentui/core</code> references left by the ink migration (
            {issue(293)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.8.0",
    date: "2026-05-20",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm uninstall &lt;name&gt;</code> — new command with full
            reverse-installation logic. Supports <code>-s &lt;scope&gt;</code>{" "}
            and <code>-t, --tool &lt;provider&gt;</code> filters, automatically
            relocates the real folder to another surviving provider when the
            canonical host is being removed, cleans up empty parent dirs, and
            shows scope/tool/relocation info in the confirmation prompt (
            {issue(279)})
          </>,
          <>
            New <code>refresh-index</code> skill — re-ingests every already-
            enabled repo in <code>data/skill-index-resources.json</code> in one
            guided workflow (sync, classify, verify catalog, then a
            confirmation-gated commit + PR). Inverse of{" "}
            <code>skill-index-updater</code> ({issue(290)})
          </>,
          <>
            Reorder install tool list by user preference —{" "}
            <code>DEFAULT_PROVIDERS</code> now leads with claude, codex,
            opencode, pi, hermes, openclaw; added the <code>pi</code> provider;{" "}
            <code>mergeWithDefaults</code> inserts new defaults in their
            canonical priority slot on upgrade ({issue(291)})
          </>,
          <>
            Repo-derived bundles — repo indexing now emits zero/one/multiple
            bundle records per repository, merging explicit metadata with
            best-effort inference. Exposed via CLI bundle load/list and the
            website bundle catalog; 196 inferred bundles refreshed across 28
            repos ({issue(275)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            <code>asm uninstall &lt;name&gt; -t &lt;provider&gt;</code>{" "}
            preserves the <code>.skill-lock.json</code> entry when other
            providers still have the skill installed, so subsequent{" "}
            <code>asm list</code>/<code>asm update</code> keep working on the
            survivors. Full-uninstall (no <code>-t</code>) still drops the entry
            as before ({issue(284)})
          </>,
          <>
            Uninstaller cleans up partial state on EXDEV cp fallback failure —
            half-written destinations are removed instead of being left behind (
            {issue(283)})
          </>,
          <>
            Uninstaller surfaces relocation failures via non-zero exit code, so
            CI and scripted callers see the failure ({issue(282)})
          </>,
          <>
            <code>fix(test):</code> Bundle modify/export tests no longer leak
            installed skill copies into the user&apos;s real{" "}
            <code>~/.claude/skills/</code> ({issue(288)})
          </>,
          <>
            <code>fix(ci):</code> Replace apt-based trivy install with a binary
            download to avoid Azure mirror timeouts
          </>,
        ],
      },
      {
        tag: "docs",
        items: [
          <>
            Document <code>asm bundle</code> command and the predefined bundles
            in the README ({issue(202)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Supply-chain hardening across npm and GitHub Actions — pinned
            versions, ignore-scripts hardening, lockfile checks, dependency
            cooldown declaration ({issue(277)})
          </>,
          <>
            Refresh indexed skill sources across all 30 curated repos — net
            skill count updated across the catalog ({issue(295)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.7.0",
    date: "2026-05-10",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Quick Start section on the catalog skill detail page — guided
            three-step workflow (Security Check, Quality Evaluation, Install)
            with copy-to-clipboard buttons ({pr(273)})
          </>,
          <>
            <code>romainsimon/paperasse</code> added to the curated skill index
            — 6 French bureaucracy skills (commissaire-aux-comptes, comptable,
            controleur-fiscal, fiscaliste, notaire, syndic) ({pr(271)})
          </>,
          <>
            Re-synced <code>coreyhaines31/marketingskills</code> — 1 new
            co-marketing skill added ({pr(268)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            <code>fix(test):</code> Update skill-detail tests for UI changes
          </>,
          <>
            <code>fix(test-spawn):</code> Kill children on parent disconnect
          </>,
        ],
      },
      {
        tag: "docs",
        items: [
          <>
            Skill audit for issue #269 — security scan of 284 installed skills
            against prompt injection and credential theft risks, zero
            strict-risk hits found ({pr(270)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          "Re-synced all 30 curated skill sources — catalog updated across the board",
          "Clean up repository and expand .gitignore — removed backup files, added dev tool directories",
        ],
      },
    ],
  },
  {
    version: "2.6.2",
    date: "2026-05-07",
    sections: [
      {
        tag: "changed",
        items: [
          <>
            Re-index 2 new curated skill sources —{" "}
            <code>warpdotdev/oz-skills</code> (15 skills) and{" "}
            <code>entireio/skills</code> (5 cross-agent skills); catalog now
            reaches 7,036 skills across 31 repos ({pr(264)})
          </>,
          <>
            Same-name skill dedup within a single repo by directory priority —
            keeps exactly one entry when one repo ships a skill at multiple
            install paths; cross-repo duplicates remain independent ({pr(265)},{" "}
            {pr(266)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.6.1",
    date: "2026-05-03",
    sections: [
      {
        tag: "fixed",
        items: [
          <>
            <code>asm link</code> handles non-existent paths and directory
            symlinks gracefully — bare registry-style names (e.g.{" "}
            <code>asm link code-review</code>) and missing paths exit 1 with a
            polished error and an <code>asm install &lt;name&gt;</code>{" "}
            suggestion instead of crashing with a Node stack trace; the
            top-level path probe now uses <code>stat</code> instead of{" "}
            <code>lstat</code> so directory symlinks are followed (re-linking an
            already-linked skill works), while inner-loop entry classification
            still uses <code>lstat</code> to avoid traversing nested symlinks (
            {pr(262)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.6.0",
    date: "2026-05-01",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>skill-upstream-pr</code> built-in skill — automates opening
            upstream pull requests with the improvements applied locally so
            edits flow back to the source repo ({pr(244)})
          </>,
          <>
            <code>asm eval</code> accepts <code>author</code> as the canonical
            frontmatter field, with <code>creator</code> kept as a backwards
            compatible alias ({pr(243)})
          </>,
          <>
            <code>skill-best-practice</code> aligned with{" "}
            <code>skill-creator</code> v1.7.1 so eval guidance and authoring
            guidance stay in lockstep ({pr(246)}, {pr(248)})
          </>,
          <>
            <code>skill-auto-improver</code> adapted to the{" "}
            <code>skill-creator</code> standard — same frontmatter shape,
            section ordering, and prose conventions as the rest of the built-ins
            ({pr(253)}, {pr(254)})
          </>,
          <>
            <code>Paramchoudhary/ResumeSkills</code> source added to the curated
            skill index ({pr(256)}, {pr(259)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Website install-path label now disambiguates skills with colliding
            names so users see which provider/path each card maps to ({pr(241)},{" "}
            {pr(242)})
          </>,
          <>
            <code>asm install</code> treats path-shaped inputs that exist on
            disk as local paths instead of trying to resolve them as registry
            slugs ({pr(249)}, {pr(250)})
          </>,
          <>
            <code>asm install</code> respects <code>--path</code> and{" "}
            <code>--all</code> when scoping subpath installs and duplicate
            discovery — previously these flags were ignored during the duplicate
            scan ({pr(251)}, {pr(252)}, {pr(255)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Local-first security baseline plus a CI mirror — pre-commit and
            pre-push checks run locally and the same suite runs in CI so
            regressions are caught before review ({pr(257)})
          </>,
          <>
            <code>skill-index-updater</code> brought up to the{" "}
            <code>skill-creator</code> standard ({pr(258)})
          </>,
          <>
            <code>skill-creator</code> bundled skill content refreshed to the
            latest upstream (commit <code>222b387</code>)
          </>,
          <>
            Re-synced all 27 enabled skill sources in the curated index so stale
            revisions are cleared out ({pr(260)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.5.0",
    date: "2026-04-24",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Bundle builder UI on the catalog website — interactive cart flow
            with localStorage persistence across routes, bundle metadata form
            (name / description / author / tags), and either{" "}
            <code>BundleManifest</code> JSON export or a pre-filled GitHub
            feature-request issue to publish the bundle ({pr(238)}, {pr(240)})
          </>,
          <>
            <code>google/skills</code> and{" "}
            <code>antonbabenko/terraform-skill</code> sources in the skill-index
            — 13 Google product/technology skills plus a Terraform/OpenTofu
            skill for AI agents ({pr(237)})
          </>,
          <>
            <code>asm eval</code> warning when <code>README.md</code> sits at
            the skill root — flags a common packaging mistake that previously
            slipped through scoring ({issue(227)}, {pr(234)})
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Redesign the website <code>/changelog</code> page with an editorial
            release-log aesthetic — two-column layout with a Fraunces +
            Instrument Serif masthead, JetBrains Mono sticky version index,
            outlined tag pills, and numbered receipt-style entries; existing{" "}
            <code>ENTRIES</code> data preserved verbatim
          </>,
          <>
            Remove the <code>eu-project-ops</code> predefined website bundle and
            update bundle tests and the website changelog bundle count to match
            the reduced set
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            <code>deploy-website.yml</code> workflow now also triggers on{" "}
            <code>website-src/**</code> and <code>package.json</code> changes —
            previously release commits that bumped only those paths would not
            fire the workflow, leaving the live site stale
          </>,
        ],
      },
    ],
  },
  {
    version: "2.4.0",
    date: "2026-04-23",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>skill-auto-improver</code> built-in skill — eval-driven
            improvement loop that runs <code>asm eval</code>, applies
            deterministic <code>--fix</code>, then iterates per-category
            playbook edits until a skill clears the 85/8 quality floor
            (overallScore &gt; 85 AND every category &ge; 8) or stops with a
            blocker report ({issue(209)}, {pr(218)})
          </>,
          <>
            <code>asm bundle modify</code> and <code>asm bundle export</code>{" "}
            subcommands — non-interactive editing via <code>--add</code>,{" "}
            <code>--remove</code>, <code>--description</code>,{" "}
            <code>--author</code>, <code>--tags</code>, plus an interactive
            prompt mode and JSON export with <code>--force</code> /{" "}
            <code>--json</code> ({issue(204)}, {issue(205)}, {pr(208)})
          </>,
          <>
            Ship 4 curated pre-defined bundles for popular workflows (
            <code>frontend-dev</code>, <code>devops</code>,{" "}
            <code>ios-release</code>, <code>content-writing</code>) — new{" "}
            <code>--predefined</code> flag on <code>asm bundle list</code> (
            {issue(206)}, {pr(211)})
          </>,
          <>
            Full React + Vite + Tailwind + shadcn/ui rewrite of the ASM catalog
            website — replaces the 4.4k-line single-file <code>index.html</code>{" "}
            with a sidebar + detail two-pane layout for catalog and bundles,
            plus <code>/bundles</code>, <code>/docs</code>, and{" "}
            <code>/changelog</code> SPA pages ({issue(228)}, {issue(229)},{" "}
            {pr(230)}, {pr(231)}, {issue(207)}, {pr(215)})
          </>,
          <>
            <code>react-window</code> virtualization of the catalog sidebar —
            click latency on the 6,783-skill catalog drops from ~10s to instant
            ({pr(232)})
          </>,
          <>
            Mobile burger menu consolidating theme toggle, GitHub link, and nav
            items at <code>&le;768px</code> with aria-expanded, aria-controls,
            Escape-to-close, and outside-click dismissal ({pr(216)}, {pr(217)})
          </>,
          "Real ASM nexus logo in the website header",
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Drop Bun from the toolchain — replace <code>@opentui/core</code>{" "}
            with <code>ink</code> for the TUI so CLI and TUI both run on Node
            &ge;18 alone, removing the <code>bun:ffi</code> native dependency (
            {pr(224)}, {pr(226)})
          </>,
          <>
            Make <code>bun</code> optional at install time — CLI runs on Node;
            Bun is only required for interactive TUI mode ({pr(221)}, {pr(223)})
          </>,
          <>
            Rename eval provider ID <code>skill-creator</code> →{" "}
            <code>skill-best-practice</code> to avoid collision with the
            Anthropic <code>skill-creator</code> skill; include warning-severity
            checks in the score denominator; add per-check √/×/⚠ breakdown under
            each extra provider&apos;s score line
          </>,
        ],
      },
      {
        tag: "performance",
        items: [
          <>
            Split <code>catalog.json</code> into a compact list + a MiniSearch
            index — faster initial load and smaller per-request payloads on the
            website ({issue(214)}, {pr(220)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Include <code>relPath</code> in the catalog dedup key so
            plugin-bundle variants aren&apos;t dropped — recovers ~3k
            installable targets that the <code>owner/repo::name</code> key had
            silently collapsed; regression tests assert{" "}
            <code>totalSkills === skills.length</code> and unique{" "}
            <code>installUrl</code> per entry ({issue(201)}, {pr(203)})
          </>,
          <>
            Opt into React Router v7 future flags (
            <code>v7_startTransition</code>, <code>v7_relativeSplatPath</code>)
            to silence v6 deprecation warnings
          </>,
          "Import test accounts for missing providers so the test suite runs cleanly when optional providers aren't installed",
        ],
      },
    ],
  },
  {
    version: "2.3.0",
    date: "2026-04-21",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Add <code>skill-best-practice</code> deterministic eval provider —
            complements the <code>quality</code> provider with rule-based checks
            that validate SKILL.md frontmatter, naming, and description shape (
            {pr(197)}, {pr(198)})
          </>,
          <>
            <code>asm eval</code> accepts GitHub refs and batch-evaluates
            collections — point at a repo or collection and score every skill in
            one command ({pr(196)})
          </>,
          <>
            Scannable <code>asm list</code> output for large inventories —
            denser, easier-to-scan rows optimised for users with hundreds of
            installed skills ({pr(192)}, {pr(195)})
          </>,
          <>
            Multi-axis filtering and search highlighting on the catalog page —
            filter skills by multiple criteria simultaneously with matched terms
            highlighted in results ({pr(186)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          "Preserve escaped HTML entities in search highlights so angle brackets and ampersands render correctly in highlighted matches",
          <>
            Keyboard activation on the install CTA and sort safety on unknown
            grades ({pr(186)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.2.0",
    date: "2026-04-20",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Show estimated token count and <code>asm eval</code> scores on every
            consumer surface — website cards/modal, TUI list/detail, and CLI{" "}
            <code>inspect</code>. Token count uses a <code>words + spaces</code>{" "}
            heuristic labelled with <code>~</code>; eval scores include overall
            score, letter grade, per-category breakdown, and an explicit empty
            state pointing to <code>asm eval &lt;skill&gt;</code> when data is
            missing. Catalog payload is the single source of truth, so all 3,140
            indexed skills carry both signals ({pr(191)}, closes {issue(187)},{" "}
            {issue(188)})
          </>,
          <>
            Refreshed Documentation page with the full <code>asm</code> command
            reference — adds 6 missing commands (<code>import</code>,{" "}
            <code>outdated</code>, <code>update</code>, <code>doctor</code>,{" "}
            <code>bundle</code>, <code>config path</code>), expands
            global-options and install-flags tables, and adds per-command
            sections with flags and runnable examples for <code>list</code>,{" "}
            <code>search</code>, <code>inspect</code>, <code>audit</code>,{" "}
            <code>uninstall</code>, <code>stats</code>, <code>doctor</code>,{" "}
            <code>bundle</code>, <code>index</code>, <code>outdated</code>/
            <code>update</code>, <code>export</code>/<code>import</code>, and{" "}
            <code>config</code> ({pr(190)}, closes {issue(189)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.1.0",
    date: "2026-04-20",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>heygen-com/hyperframes</code> curated-index entry — 5 new
            skills (hyperframes, hyperframes-cli, hyperframes-registry,
            website-to-hyperframes, gsap) for HTML-based video composition (
            {pr(184)})
          </>,
          <>
            Re-indexed <code>mattpocock/skills</code> (18 → 21 skills) (
            {pr(183)})
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Skill discovery now scans 5 levels deep (was 3), catching skills
            nested under{" "}
            <code>plugins/&lt;group&gt;/skills/&lt;skill&gt;/SKILL.md</code>.
            All curated repos re-indexed — catalog grew from ~1,700 to 3,135
            skills across 24 repos ({pr(185)})
          </>,
        ],
      },
    ],
  },
  {
    version: "2.0.0",
    date: "2026-04-19",
    sections: [
      {
        tag: "breaking",
        items: [
          <>
            Drop the <code>skillgrade</code> runtime provider and its bundled
            binary — <code>asm eval &lt;skill&gt;</code> is now zero-config (no
            external binary, API key, Docker, or <code>eval.yaml</code>). The
            built-in <code>quality</code> provider scores every skill out of the
            box ({pr(180)}, {pr(182)})
          </>,
          <>
            Remove CLI flags <code>--runtime</code>, <code>--runtime init</code>
            , <code>--preset</code>, <code>--provider</code>,{" "}
            <code>--compare</code>, <code>--threshold</code>, and the{" "}
            <code>ASM_SKILLGRADE_BIN</code> env var. CI pipelines using these
            flags will fail on upgrade
          </>,
          <>
            Remove <code>docs/skillgrade-integration.md</code>
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Cut ~5–10 MB from the npm tarball by dropping{" "}
            <code>skillgrade</code> from <code>dependencies</code> and{" "}
            <code>bundledDependencies</code>
          </>,
        ],
      },
    ],
  },
  {
    version: "1.22.0",
    date: "2026-04-19",
    sections: [
      {
        tag: "added",
        items: [
          <>
            PATH shadowing detection — <code>asm --version</code> warns when
            multiple <code>asm</code> binaries are found on <code>PATH</code>;{" "}
            <code>asm doctor</code> gains a new{" "}
            <code>checkNoPathShadowing</code> check; npm postinstall warns at
            install time; <code>install.sh</code> adds a bash-side warning
          </>,
          <>
            Expanded <code>skillgrade-missing</code> error in{" "}
            <code>asm eval</code> with a manual fallback — guides users through
            installing Skillgrade by hand when automatic install fails
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Bundle <code>skillgrade</code> via <code>bundledDependencies</code>{" "}
            — ships inside the <code>asm</code> package, always available
            without a separate install step
          </>,
          <>
            <code>asm eval --runtime init</code> auto-initialises{" "}
            <code>eval.yaml</code> when missing; corrected misleading init hint
            in CLI output
          </>,
        ],
      },
    ],
  },
  {
    version: "1.21.0",
    date: "2026-04-19",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm eval &lt;skill&gt;</code> scored-rubric static quality
            lint through a new pluggable provider framework (
            <code>quality@1.0.0</code>)
          </>,
          <>
            <code>asm eval --runtime</code> runtime evaluation via{" "}
            <a
              href="https://github.com/mgechev/skillgrade"
              target="_blank"
              rel="noopener noreferrer"
            >
              skillgrade
            </a>{" "}
            — LLM-judge + deterministic graders in a Docker sandbox (
            <strong>
              skillgrade now ships bundled with asm — zero extra install
            </strong>
            )
          </>,
          <>
            <code>ASM_SKILLGRADE_BIN</code> env override to point at a specific
            skillgrade binary (custom builds, PATH-installed versions, CI
            pinning)
          </>,
          <>
            <code>asm eval --runtime init</code> scaffolds an{" "}
            <code>eval.yaml</code> for the active skill
          </>,
          <>
            <code>asm eval --preset smoke|reliable|regression</code>,{" "}
            <code>--threshold</code>, <code>--provider docker|local</code> flags
          </>,
          <>
            <code>
              asm eval --compare &lt;id&gt;@&lt;v1&gt;,&lt;id&gt;@&lt;v2&gt;
            </code>{" "}
            diffs two provider versions on the same skill before promoting an
            upgrade
          </>,
          <>
            <code>asm eval-providers list</code> shows registered providers,
            versions, schema version, and required externals
          </>,
          <>
            Pluggable <code>EvalProvider</code> contract with semver-range
            resolution and versioned <code>EvalResult</code> schema (new{" "}
            <code>src/eval/</code> module)
          </>,
          <>
            Config section <code>eval.providers.*</code> in{" "}
            <code>~/.asm/config.yml</code> for pinning provider versions and
            runtime options
          </>,
          <>
            Add <strong>Hermes</strong> as a built-in provider (18 providers
            total) — supports <code>~/.hermes/skills/</code> and{" "}
            <code>.hermes/skills/</code>
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Recognize Windows drive paths (e.g. <code>C:\</code>) as local
            sources in <code>asm install</code>
          </>,
        ],
      },
      {
        tag: "docs",
        items: [
          <>
            Add{" "}
            <a
              href={`${REPO}/blob/main/docs/eval-providers.md`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <code>docs/eval-providers.md</code>
            </a>{" "}
            — provider model, version pinning, <code>--compare</code> workflow,
            5-step guide to add a new provider
          </>,
          <>
            Add{" "}
            <a
              href={`${REPO}/blob/main/docs/skillgrade-integration.md`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <code>docs/skillgrade-integration.md</code>
            </a>{" "}
            — install, first <code>eval.yaml</code>, presets, CI usage,
            troubleshooting
          </>,
          <>
            Document the <code>src/eval/</code> module in{" "}
            <code>docs/ARCHITECTURE.md</code>
          </>,
        ],
      },
    ],
  },
  {
    version: "1.20.0",
    date: "2026-04-12",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Add <code>asm publish</code> command for publishing skills to the
            ASM Registry
          </>,
          "Add registry-based skill resolution — install by bare name without GitHub URLs",
          <>
            Add <code>asm outdated</code> and <code>asm update</code> commands
            for skill version management
          </>,
          <>
            Add <code>asm doctor</code> environment health check command
          </>,
          <>
            Add <code>--machine</code> flag to all commands with stable v1 JSON
            envelope
          </>,
          "Add plugin marketplace skill discovery and Codex marketplace support",
          "Add dedicated Registry page to the website with publish/install guides",
          <>
            Support multiple skill paths in <code>asm link</code>
          </>,
          <>
            Add <code>skill_path</code> to registry manifest for multi-skill
            repos
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          "Support commit SHA refs in skill clone for pinned installs",
          <>
            Create provider directory before symlinking in <code>asm link</code>
          </>,
          "Separate unit-tests CI job to avoid config file race condition",
        ],
      },
      {
        tag: "docs",
        items: [
          "Add ASM Registry publish/install section to README and website",
          <>
            Improve <code>asm link</code> usage examples for local skill
            development
          </>,
        ],
      },
    ],
  },
  {
    version: "1.19.0",
    date: "2026-03-28",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Add <code>asm bundle</code> command with five subcommands (
            <code>create</code>, <code>install</code>, <code>list</code>,{" "}
            <code>show</code>, <code>remove</code>) for reusable skill
            collections
          </>,
          "Remember user tool selection across runs — pre-checked defaults on subsequent interactive prompts",
          <>
            Support linking multiple skills from the same folder via{" "}
            <code>asm link</code>
          </>,
          <>
            Add <code>Imbad0202/academic-research-skills</code> to curated skill
            index — 4 new academic workflow skills
          </>,
        ],
      },
      {
        tag: "docs",
        items: [
          "Add Best Practices page to website with curated resources for skill authors",
        ],
      },
    ],
  },
  {
    version: "1.18.0",
    date: "2026-03-28",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Add <code>alirezarezvani/claude-skills</code> to curated skill index
            — 451 new skills across engineering, marketing, product, compliance,
            C-level advisory, and more
          </>,
        ],
      },
      {
        tag: "docs",
        items: [
          "Update skill count from 2,600+ to 2,800+ across README, website, and OG image",
          "Update Open-Source Skill Collections table with refreshed skill counts",
        ],
      },
    ],
  },
  {
    version: "1.17.0",
    date: "2026-03-26",
    sections: [
      {
        tag: "added",
        items: [
          "Acknowledgements section to README and landing page with contributor cards, avatars, PR counts, and dependency cards",
        ],
      },
      {
        tag: "fixed",
        items: [
          "Handle Windows backslash path separators in skill name extraction",
          "Load acknowledgements from JSON source of truth",
          "Fix PR count mismatch and improve data sync",
        ],
      },
      {
        tag: "changed",
        items: [
          "Expand E2E coverage — 87 to 139 tests across Node and Bun runners",
        ],
      },
    ],
  },
  {
    version: "1.16.0",
    date: "2026-03-25",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm import</code> command for restoring skills from exported
            JSON manifests with <code>--force</code>, <code>--scope</code>, and{" "}
            <code>--json</code> flags
          </>,
          <>
            Match count and install hints to <code>asm search</code> available
            skills output
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Handle <code>--json</code> flag on empty manifest import
          </>,
        ],
      },
      {
        tag: "changed",
        items: ["Reorder provider list by priority and default-check agents"],
      },
    ],
  },
  {
    version: "1.15.1",
    date: "2026-03-25",
    sections: [
      {
        tag: "added",
        items: ["Gemini CLI and Google Antigravity as built-in providers"],
      },
      { tag: "docs", items: ["Update skill count from 1,700+ to 2,600+"] },
    ],
  },
  {
    version: "1.15.0",
    date: "2026-03-24",
    sections: [
      {
        tag: "added",
        items: [
          "4 new skill sources added to curated index",
          "Verified badge to skills during ingestion",
          "Light/dark theme toggle to skill catalog",
          "Docs page, changelog page, and version display on website",
          "Copy buttons to docs page code blocks",
          "Installing Skills from Local Files documentation section",
          "Master-cai/Research-Paper-Writing-Skills to curated skill index",
        ],
      },
      {
        tag: "fixed",
        items: [
          "Website: enforce 44px touch targets and 12px min font sizes",
          "Website: improve touch targets, font sizes, and overflow handling",
          "Website: make catalog page fully responsive on mobile",
          "Website: theme remaining hardcoded colors and improve contrast",
          "Website: address theme review feedback",
          "Verified-badge: address review feedback",
          "Add trailing newline to .gitignore",
          "Remove hardcoded path and fix maxdepth in skill-index-updater",
          "Website: rebuild changelog from GitHub releases as source of truth",
          "Website: add missing versions to changelog page",
          "Website: address review feedback for docs/changelog pages",
          "Installer: update picker test for deselected defaults",
        ],
      },
    ],
  },
  {
    version: "1.14.0",
    date: "2026-03-24",
    sections: [
      {
        tag: "added",
        items: [
          "Skill catalog website with search, category filters, and one-click install commands",
          <>
            SEO optimization, AI bot indexing (<code>llms.txt</code>,{" "}
            <code>robots.txt</code>), and Google Analytics
          </>,
          "Redesign logo as The Nexus — hub-and-spoke skill graph brand identity",
          "GitHub star count and SKILL.md link on catalog website",
          "Usability review improvements and Nexus logo update for catalog",
          <>
            <code>.skill-lock.json</code> to track installed skills with
            integrity hashes
          </>,
          <>
            Re-index existing repos with <code>compatibility</code> and{" "}
            <code>allowedTools</code> fields
          </>,
          "6 new skill sources added to index",
          "Scope selection step for global/project install",
        ],
      },
      {
        tag: "fixed",
        items: [
          "Null-skills validation bug in lock module",
          <>
            Git identity in <code>getCommitHash</code> test for CI compatibility
          </>,
          "Correct step counter in install flow",
        ],
      },
    ],
  },
  {
    version: "1.13.1",
    date: "2026-03-23",
    sections: [
      {
        tag: "fixed",
        items: [
          <>
            Node.js v25 compatibility: resolve{" "}
            <code>ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING</code>
          </>,
          <>
            Cross-runtime TUI support: <code>bun:ffi</code> shim with real FFI
            on Bun, no-op stubs on Node.js
          </>,
          "Auto re-exec with Bun for interactive TUI mode when running on Node.js",
          <>
            Clean <code>dist/</code> before build to prevent stale chunks
          </>,
        ],
      },
    ],
  },
  {
    version: "1.13.0",
    date: "2026-03-23",
    sections: [
      {
        tag: "added",
        items: [
          "Parse and display all 6 SKILL.md frontmatter fields: name, description, license, compatibility, allowed-tools, metadata",
          <>
            <code>allowed-tools</code> risk coloring in CLI and TUI (red for
            Bash/Write/Edit, yellow for WebFetch/WebSearch)
          </>,
          "Warning line for skills with high-risk tools",
          <>
            <code>license</code>, <code>compatibility</code>, and{" "}
            <code>allowedTools</code> in <code>--json</code> output
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            <code>asm index search --json</code> now includes compatibility and
            allowedTools fields
          </>,
          "TUI detail overlay height accounts for warning row",
        ],
      },
    ],
  },
  {
    version: "1.12.0",
    date: "2026-03-23",
    sections: [
      {
        tag: "added",
        items: [
          "MiniMax-AI/skills repo to curated skill index — 10 new skills",
          "Enrich skill-index with license/creator metadata and filter flags",
          <>
            Extract curated skill repos into{" "}
            <code>data/skill-index-resources.json</code>
          </>,
          <>
            <code>effort</code> field in SKILL.md frontmatter
          </>,
          "E2E tests and multi-job CI pipeline for Node 18/20/22",
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Stub <code>bun:ffi</code> at build time for Node.js compatibility
          </>,
          <>
            Scope unit-tests CI job to <code>src/</code> to exclude E2E tests
          </>,
        ],
      },
    ],
  },
  {
    version: "1.11.0",
    date: "2026-03-21",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Interactive checkbox picker for multi-skill install (navigate with
            ↑/↓, toggle with Space, select all with <code>a</code>)
          </>,
          "Search/filter in checkbox picker for long lists",
          "Interactive checkbox picker for provider selection during config",
          "Support Vercel skills CLI install format",
          "Support installing skills from local folder paths",
          <>
            Wave 1 provider expansion — 8 new providers, <code>$EDITOR</code>{" "}
            config fix, creator column
          </>,
          'Rename user-facing "Provider" to "Tool" in CLI and TUI',
        ],
      },
      {
        tag: "fixed",
        items: [
          <>
            Change shebang to <code>node</code> for npm global install
            compatibility
          </>,
          "Skill detail TUI description overflow",
          "Guard ingester/audit against local paths and restrict tilde expansion",
          "Checkbox picker re-render cursor positioning",
        ],
      },
    ],
  },
  {
    version: "1.10.0",
    date: "2026-03-18",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm index</code> command with bundled pre-indexed skill data
            for fast offline discovery
          </>,
          <>
            Support nested metadata blocks in SKILL.md frontmatter (dot
            notation: <code>metadata.version</code>)
          </>,
          <>
            <code>resolveVersion()</code> helper for consistent version
            resolution
          </>,
          <>
            Updated <code>asm init</code> scaffold template with metadata block
            format
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          "Duplicate install names in multi-skill installs",
          <>
            Valid JSON for <code>asm audit security --all --json</code> when no
            skills found
          </>,
          <>
            Upgrade <code>actions/checkout</code> to v5 for Node.js 20
            deprecation
          </>,
        ],
      },
    ],
  },
  {
    version: "1.9.0",
    date: "2026-03-14",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Support GitHub subfolder URLs for <code>asm install</code> and{" "}
            <code>asm audit security</code>
          </>,
          <>
            <code>github:owner/repo#ref:path</code> shorthand syntax for
            subfolder installs
          </>,
          <>
            <code>resolveSubpath()</code> using <code>git ls-remote</code> to
            disambiguate branches from paths
          </>,
        ],
      },
    ],
  },
  {
    version: "1.8.3",
    date: "2026-03-14",
    sections: [
      {
        tag: "fixed",
        items: [
          "Replace Unicode box-drawing characters with ASCII equivalents for terminal compatibility",
        ],
      },
    ],
  },
  {
    version: "1.8.2",
    date: "2026-03-14",
    sections: [
      {
        tag: "added",
        items: [
          "Redesigned security audit report with compact 4-zone layout",
          "Deduplicate matches so same file:line appears once per category",
          "Group matches by file for compact rendering",
          "Aggregate critical/warning/info counts in threat summary",
        ],
      },
    ],
  },
  {
    version: "1.8.1",
    date: "2026-03-14",
    sections: [
      {
        tag: "fixed",
        items: [
          "Duplicate skill removal now creates symlinks to the kept instance instead of just deleting",
        ],
      },
    ],
  },
  {
    version: "1.8.0",
    date: "2026-03-14",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>--transport &lt;https|ssh|auto&gt;</code> flag for private
            GitHub repos via SSH
          </>,
          <>
            <code>asm audit security</code> subcommand for scanning dangerous
            patterns
          </>,
          <>
            <code>--all</code> flag for <code>asm audit security</code> to audit
            all installed skills
          </>,
          "Audit remote GitHub skills before installing",
        ],
      },
    ],
  },
  {
    version: "1.7.0",
    date: "2026-03-13",
    sections: [
      {
        tag: "added",
        items: [
          <>
            YAML frontmatter validation for SKILL.md files using the{" "}
            <code>yaml</code> library
          </>,
          <>
            Detect and report <code>invalid-yaml</code> warnings in{" "}
            <code>asm inspect</code> and <code>asm list</code>
          </>,
        ],
      },
    ],
  },
  {
    version: "1.6.2",
    date: "2026-03-13",
    sections: [
      {
        tag: "fixed",
        items: [
          'Suppress "fatal: not a git repository" stderr noise outside git repos',
          "Fix 7 failing tests to match new grouped CLI output format from v1.6.0",
        ],
      },
    ],
  },
  {
    version: "1.6.1",
    date: "2026-03-13",
    sections: [
      {
        tag: "fixed",
        items: [
          <>
            Replace Unicode bar chart characters with ASCII-safe chars in{" "}
            <code>asm stats</code>
          </>,
        ],
      },
    ],
  },
  {
    version: "1.6.0",
    date: "2026-03-13",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Default grouped list view with colored <code>[Provider]</code>{" "}
            badges
          </>,
          <>
            <code>--flat</code> flag for list and search commands
          </>,
          <>
            <code>-p/--provider</code> filter on list and search
          </>,
          "Stats dashboard with ASCII bar charts",
          "Provider-specific colors throughout CLI output",
          <>
            Summary footer on <code>list</code> output
          </>,
          <>
            Practical examples in all subcommand <code>--help</code> texts
          </>,
          "Actionable error hints and audit hints",
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Paths shortened with <code>~</code> prefix throughout all CLI output
          </>,
          "Inspect output uses lighter header style with provider badges",
          <>
            <code>stats --json</code> omits <code>perSkillDiskBytes</code> by
            default
          </>,
        ],
      },
    ],
  },
  {
    version: "1.5.1",
    date: "2026-03-13",
    sections: [
      {
        tag: "fixed",
        items: [
          "Compact batch install output with progress counter",
          "Replace Unicode characters with ASCII-safe equivalents",
          "Fix process hang after interactive provider selection",
        ],
      },
    ],
  },
  {
    version: "1.5.0",
    date: "2026-03-13",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm install -p all</code> to install across all enabled
            providers
          </>,
          "Primary provider receives files; others get relative symlinks",
          'Interactive provider picker includes "All providers" option',
        ],
      },
    ],
  },
  {
    version: "1.4.1",
    date: "2026-03-13",
    sections: [
      {
        tag: "added",
        items: [
          "Accept plain HTTPS GitHub URLs for install",
          <>
            Support for <code>.git</code> suffix, <code>/tree/branch</code>{" "}
            paths, and trailing slashes
          </>,
        ],
      },
      {
        tag: "fixed",
        items: ["Type annotations to fix implicit any errors"],
      },
    ],
  },
  {
    version: "1.4.0",
    date: "2026-03-13",
    sections: [
      {
        tag: "added",
        items: [
          <>
            <code>asm install github:user/repo</code> command
          </>,
          <>
            <code>--verbose</code> / <code>-V</code> flag for debug output
          </>,
          "Node.js compatibility layer, config backup, semver sort",
          <>
            <code>export</code>, <code>init</code>, <code>stats</code>,{" "}
            <code>link</code> commands and skill health warnings
          </>,
        ],
      },
      {
        tag: "fixed",
        items: ["Pin @opentui/core to exact version 0.1.87 for stability"],
      },
    ],
  },
  {
    version: "1.3.0",
    date: "2026-03-11",
    sections: [
      {
        tag: "added",
        items: [
          "Symlink-aware duplicate detection",
          <>
            <code>realPath</code> field on scanned skills via{" "}
            <code>fs.realpath()</code>
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          "Audit deduplicates by resolved real path, preferring non-symlink entries",
        ],
      },
    ],
  },
  {
    version: "1.2.0",
    date: "2026-03-11",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Build step (<code>bun run build</code>) for npm distribution
          </>,
          "Build script with version and commit hash injection",
          <>
            <code>prepublishOnly</code> script for auto-build before publish
          </>,
        ],
      },
      {
        tag: "changed",
        items: [
          <>
            Bin entry points reference bundled <code>dist/</code> instead of raw
            TypeScript
          </>,
        ],
      },
      {
        tag: "fixed",
        items: [
          "Version display works in both development and production modes",
        ],
      },
    ],
  },
  {
    version: "1.1.0",
    date: "2026-03-11",
    sections: [
      {
        tag: "added",
        items: [
          <>
            Non-interactive CLI mode with <code>asm</code> shorthand command
          </>,
          <>
            Duplicate skill audit — detect and remove duplicates across
            providers (<code>asm audit</code>)
          </>,
          <>
            JSON output support (<code>--json</code>) for CLI commands
          </>,
          <>
            One-command install script (<code>curl | bash</code>)
          </>,
          "TUI audit overlay with two-phase workflow",
        ],
      },
      {
        tag: "changed",
        items: ["Rebranded project to agent-skill-manager"],
      },
      {
        tag: "fixed",
        items: ["Bun global bin PATH handling and alias creation in installer"],
      },
    ],
  },
  {
    version: "1.0.0",
    date: "2026-03-11",
    sections: [
      {
        tag: "added",
        items: [
          "Interactive TUI dashboard built with OpenTUI and Bun",
          "Multi-agent support: Claude Code, Codex, OpenClaw, and generic Agents",
          <>
            Configurable providers via{" "}
            <code>~/.config/agent-skill-manager/config.json</code>
          </>,
          "Global and project scope filtering with Tab cycling",
          "Real-time search and sort (by name, version, location)",
          "Detailed skill view with SKILL.md frontmatter metadata",
          "Safe uninstall with confirmation dialog and full removal plan",
          "In-TUI config editor — toggle providers on/off",
          "Pre-commit hooks, GitHub Actions CI, 63 unit tests",
        ],
      },
    ],
  },
];

const VALID_TAGS = new Set([
  "added",
  "changed",
  "fixed",
  "breaking",
  "docs",
  "performance",
]);

const TAG_LABELS = {
  added: "Added",
  changed: "Changed",
  fixed: "Fixed",
  breaking: "Breaking",
  docs: "Docs",
  performance: "Performance",
};

function pad(n) {
  return String(n).padStart(2, "0");
}

function formatDate(iso) {
  // iso: "2026-04-23"
  const [y, m, d] = iso.split("-");
  const months = [
    "JAN",
    "FEB",
    "MAR",
    "APR",
    "MAY",
    "JUN",
    "JUL",
    "AUG",
    "SEP",
    "OCT",
    "NOV",
    "DEC",
  ];
  const mi = parseInt(m, 10) - 1;
  return {
    day: d,
    month: months[mi] ?? m,
    year: y,
    short: `${months[mi] ?? m} ${parseInt(d, 10)}, ${y}`,
  };
}

function versionSlug(v) {
  return `v-${v.replace(/\./g, "-")}`;
}

function Entry({ version, date, sections }) {
  const f = formatDate(date);
  return (
    <section id={versionSlug(version)} className="cl-entry">
      <header className="cl-head">
        <h2 className="cl-v">
          <span className="prefix">VERSION</span>
          {version}
        </h2>
        <div className="cl-head-rule" aria-hidden="true" />
        <time className="cl-date" dateTime={date}>
          {f.short}
        </time>
      </header>

      {sections.map((s, i) => {
        const tagClass = VALID_TAGS.has(s.tag) ? s.tag : "added";
        const label = TAG_LABELS[tagClass] ?? tagClass;
        return (
          <div key={i} className="cl-section">
            <div className="cl-section-head">
              <span className={`cl-tag ${tagClass}`}>{label}</span>
              <span className="cl-section-rule" aria-hidden="true" />
              <span className="cl-count">
                {pad(s.items.length)}{" "}
                {s.items.length === 1 ? "entry" : "entries"}
              </span>
            </div>
            <ul className="cl-items">
              {s.items.map((item, j) => (
                <li key={j} className="cl-item">
                  <span className="cl-item-num" aria-hidden="true">
                    {pad(j + 1)}
                  </span>
                  <div className="cl-item-body">{item}</div>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

export default function ChangelogPage() {
  const latest = ENTRIES[0];
  const latestDate = formatDate(latest.date);

  return (
    <div className="cl-root mx-auto max-w-[1120px] px-1">
      <header className="cl-masthead">
        <div className="cl-kicker">
          <span className="dot" aria-hidden="true" />
          <span>Release Log · agent-skill-manager</span>
        </div>
        <h1 className="cl-title">
          What&apos;s <em>new</em>, what&apos;s next.
        </h1>
        <p className="cl-lede">
          A running record of every meaningful change shipped to{" "}
          <code
            style={{
              fontFamily: "var(--cl-mono)",
              fontSize: "0.9em",
              padding: "1px 6px",
              border: "1px solid var(--cl-rule)",
              borderRadius: 4,
              background: "var(--bg-input)",
              color: "var(--cl-ink)",
            }}
          >
            asm
          </code>{" "}
          — curated in the spirit of{" "}
          <a
            href="https://keepachangelog.com/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Keep a Changelog
          </a>
          , versioned with{" "}
          <a
            href="https://semver.org/"
            target="_blank"
            rel="noopener noreferrer"
          >
            SemVer
          </a>
          .
        </p>
        <div className="cl-meta-row">
          <span>
            Latest · <strong>v{latest.version}</strong>
          </span>
          <span>{latestDate.short}</span>
          <span>
            <strong>{ENTRIES.length}</strong> releases
          </span>
          <a
            href={`${REPO}/blob/main/CHANGELOG.md`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Full log on GitHub ↗
          </a>
        </div>
      </header>

      <div className="cl-layout">
        <aside className="cl-rail" aria-label="Version index">
          <div className="cl-rail-label">Index</div>
          <ul>
            {ENTRIES.map((e) => {
              const f = formatDate(e.date);
              return (
                <li key={e.version}>
                  <a href={`#${versionSlug(e.version)}`}>
                    <span className="v">{e.version}</span>
                    <span className="d">
                      {f.month} &apos;{f.year.slice(2)}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </aside>

        <div className="cl-stream">
          {ENTRIES.map((e, i) => (
            <Entry key={e.version} {...e} index={i} />
          ))}

          <div className="cl-outro">
            <span>— End of log —</span>
            <br />
            <a
              href={`${REPO}/releases`}
              target="_blank"
              rel="noopener noreferrer"
              style={{ marginTop: 10, display: "inline-block" }}
            >
              Watch releases on GitHub ↗
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
