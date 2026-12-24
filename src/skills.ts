/**
 * Bundled skills for dsh-openwolf: `wolf-security-audit`, `wolf-reframe`, and
 * `wolf-handoff`, registered into the harness skill registry (`ctx.skills`).
 * Independent implementation of the reference project's bundled slash commands
 * — same purpose, original content.
 *
 * @module dsh-openwolf/skills
 */

import type { SkillRegistration } from '@deepseek-ai/dsh-skill'

/** `wolf-security-audit`: layered security audit ending in a buglog-wired report. */
export const securityAuditSkill: SkillRegistration = {
  name: 'wolf-security-audit',
  source: 'bundled',
  description:
    'Layered security audit of the workspace — dependencies, secrets, injection surfaces, and authorization — ending in a severity-ranked report wired into .dshwolf/buglog.json.',
  whenToUse:
    'Run before a release, after adding dependencies, or when reviewing code that handles untrusted input, credentials, or authorization.',
  content: `# Security Audit (dsh-openwolf)

Audit the current workspace in four layers. For each layer, collect concrete
findings with file:line references; finish with a severity-ranked report and
wire every confirmed bug into \`.dshwolf/buglog.json\` with \`wolf_bug\`.

## Layer 1 — Dependencies

- Enumerate dependency manifests (\`package.json\`, \`requirements.txt\`,
  \`go.mod\`, \`Cargo.toml\`, \`Gemfile\`, \`pom.xml\`, ...) and flag:
  - known-vulnerable or unmaintained packages (check the ecosystem advisory
    database when reachable);
  - very old pinned versions with security fixes available;
  - suspiciously named or typo-squatted packages (recent publish date, few
    downloads, lookalike name);
  - scripts that run at install time (\`postinstall\`, \`prepare\`, \`setup.py
    build\`, \`build.rs\`) in third-party packages — inspect them.

## Layer 2 — Secrets

- Search for secret-bearing material in tracked files (NOT in \`.git\`):
  - API keys, tokens, passwords, connection strings, private keys;
  - \`.env\` / \`.env.*\` files and their templates (\`.env.example\` is fine to
    index, but flag any real values);
  - hardcoded credentials in code (e.g. \`password = "..."\`, \`Bearer <token>\`).
- Verify git history is clean of committed secrets (\`git log -S\` style scan);
  if a secret was committed, recommend rotation, not just removal.

## Layer 3 — Injection surfaces

- Untrusted input paths: request bodies, query params, headers, file uploads,
  CLI args, \`eval\`/template-rendering call sites, SQL/query string
  construction, shell command building, HTML rendering.
- Flag: raw SQL interpolation, \`child_process\` with concatenated shell
  strings, \`eval\`/similar on unsanitized input, \`dangerouslySetInnerHTML\`-
  style sinks with untrusted data, path traversal (user input joined into
  file paths without containment).

## Layer 4 — Authorization

- Identify auth boundaries: login/session logic, middleware, role/scope
  checks, object-level access decisions.
- Flag: missing checks on mutating endpoints, direct object access without
  ownership verification, overly permissive defaults (world-readable files,
  wide CORS, wildcard roles), missing rate limiting on sensitive endpoints.

## Report

Produce a severity-ranked report:

\`\`\`markdown
# Security audit — <workspace>
- CRITICAL: <finding> (<file:line>)
- HIGH: ...
- MEDIUM: ...
- LOW: ...
- ✓ checks passed: <list>
\`\`\`

For every CRITICAL/HIGH finding you can confirm, call \`wolf_bug\` with the
error/symptom and the fix to keep it in the buglog (prevents rediscovery).
`,
}

/** Independent 13-framework UI knowledge base for the reframe skill. */
const FRAMEWORK_KB: Array<{ name: string; tagline: string; bestFor: string }> = [
  { name: 'shadcn/ui', tagline: 'copy-paste headless components on Radix, styled with Tailwind', bestFor: 'teams that want full control of markup and styling, no lock-in' },
  { name: 'Aceternity UI', tagline: 'glamorous animated components and sections for marketing sites', bestFor: 'showcase landing pages with motion' },
  { name: 'Magic UI', tagline: 'animated, shadcn-compatible building blocks', bestFor: 'adding polish to a shadcn base' },
  { name: 'DaisyUI', tagline: 'Tailwind class-driven component classes, zero JS', bestFor: 'fast prototypes and CRUD-heavy apps' },
  { name: 'HeroUI', tagline: 'React components (ex NextUI) with Tailwind and framer-motion', bestFor: 'React apps needing batteries-included styling' },
  { name: 'Chakra UI', tagline: 'accessible React primitives with a theme system', bestFor: 'design-system-led React applications' },
  { name: 'Flowbite', tagline: 'Tailwind component library mirroring Tailwind UI look', bestFor: 'Tailwind shops wanting quick, conventional UI' },
  { name: 'Preline UI', tagline: 'Tailwind + Alpine/JS interactive components', bestFor: 'marketing sites and admin dashboards' },
  { name: 'Park UI', tagline: 'headless components with a themeable style layer', bestFor: 'brand-consistent systems over multiple targets' },
  { name: 'Origin UI', tagline: 'shadcn-style components for React with refined motion', bestFor: 'premium-feel React dashboards' },
  { name: 'Headless UI', tagline: 'unstyled accessible primitives (Tailwind Labs)', bestFor: 'fully custom design with guaranteed a11y behavior' },
  { name: 'Cult UI', tagline: 'experimental animated components for shadcn/React', bestFor: 'distinctive, characterful interfaces' },
  { name: 'Astryx', tagline: 'open-source animated Tailwind components', bestFor: 'flashy section components for landing pages' },
]

/** `wolf-reframe`: UI framework migration/audit/fix with an anti-generic mandate. */
export const reframeSkill: SkillRegistration = {
  name: 'wolf-reframe',
  source: 'bundled',
  description:
    'Design brain for UI work: pick or migrate a UI framework from a self-contained 13-framework knowledge base, or audit and fix existing UI against an anti-generic design mandate.',
  whenToUse:
    'Choosing a UI stack, migrating between frameworks, or auditing an interface that looks generic/AI-generated.',
  content: `# Reframe (dsh-openwolf)

This skill is self-contained: the 13-framework knowledge base and the
anti-generic mandate below are inline, so it works offline and needs no other
skill, resource file, or network access. \`migrate\`, \`audit\`, and \`fix\` are
modes of this skill, not separate shell commands.

## Modes

- \`reframe migrate\` — pick a target framework for the workspace and produce a
  migration plan: mapping of components, styling approach, and a risk list.
- \`reframe audit\` — audit the existing UI against the anti-generic mandate
  below; return a severity-ranked list with concrete changes.
- \`reframe fix\` — apply the audit's fixes in safe increments, verifying each
  step.

## Framework knowledge base

${FRAMEWORK_KB.map((f) => `- **${f.name}** — ${f.tagline}. Best for: ${f.bestFor}.`).join('\n')}

## Anti-generic design mandate

Distinctiveness is an acceptance criterion. The recognizable
AI-generated look is a failure state. In every audit, check for:

- **Uniform card grids** with identical padding, radius, and shadows;
- **The default gradient** (indigo→purple→pink) used as a hero background;
- **Generic hero copy** ("Unlock the power of...", "Supercharge your...");
- **Emoji bullet lists** and identical feature-card icon sets;
- **Default fonts** with no type hierarchy or personality;
- **Stock SVG illustrations** pasted from the same corpus.

For each failure, propose a concrete, brand-specific alternative (a color
token from the product palette, a type scale, a layout break, a custom
illustration direction) rather than a generic tweak.
`,
}

/** `wolf-handoff`: end-of-phase handoff into `.dshwolf/STATUS.md`. */
export const handoffSkill: SkillRegistration = {
  name: 'wolf-handoff',
  source: 'bundled',
  description:
    'Write the end-of-phase handoff into .dshwolf/STATUS.md — done, next phase, blockers, and open risks — so the next session digest starts from real state.',
  whenToUse:
    'At the end of a phase or work session, before compacting or handing off to a new session, or whenever STATUS.md no longer matches reality.',
  content: `# Handoff (dsh-openwolf)

Close the current phase by writing a concise, truthful handoff into
\`.dshwolf/STATUS.md\`. The \`## 🚀 Next phase\` section is what the next
session's injected digest shows first, so it must be the real next step, not a
placeholder.

## Steps

1. Read the current handoff: call \`wolf_status\` with no body (returns
   STATUS.md). Check \`wolf_report\` for what this session actually consumed.
2. Update STATUS.md with \`wolf_status\` (pass the full replacement body). Keep
   it within the configured state budget (default 1000 tokens for STATUS.md);
   link to files instead of pasting them.
3. Fill these sections:
   - \`## 🚀 Next phase\` — 1–5 concrete next steps, each with the file or
     command that starts it. Replace the placeholder text; never leave a line
     like "Describe the next phase here".
   - \`## ✅ Done\` — what changed in this phase, with paths and test evidence.
   - \`## 🧭 Notes\` — traps, decisions, and open risks the next session must know.
   - \`## Blocked\` (only when applicable) — the concrete blocking condition and
     what can unblock it.
4. Record durable lessons in \`.dshwolf/cerebrum.md\` via \`wolf_learn\`
   (Do-Not-Repeat for mistakes, Conventions for decisions) instead of burying
   them in STATUS.
5. Log any confirmed bug with \`wolf_bug\` so it is not rediscovered.
6. Confirm the write: call \`wolf_status\` with no body and verify the
   \`## 🚀 Next phase\` section reads as a real instruction.

## Rules

- Never write secrets, credentials, or personal data into STATUS.md.
- Do not claim work that was not verified; include the verification command.
- Keep the heading text exactly \`## 🚀 Next phase\` — the session digest matches
  that heading.
- The digest caps size; put the most important step first.
`,
}

/** All bundled skills, registered when the harness skill registry exists. */
export const bundledSkills: SkillRegistration[] = [securityAuditSkill, reframeSkill, handoffSkill]
