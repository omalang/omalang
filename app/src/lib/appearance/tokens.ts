/**
 * The design's tokens of record, and the stylesheets written out from them.
 *
 * The source files are in app/appearance/record/:
 *   token-contract.json    13 appearances x 2 modes: 34 colour roles and
 *                          16 scene tokens each;
 *   family-storybook.css   shape, type scale, edges and motion per look
 *   family-retro.css       family.
 *
 * Written out from the record (tokens.test.ts keeps each file equal to this
 * module's output; UPDATE_ROLES=1 rewrites them):
 *   roles-retro.css   the twelve Retro appearances (four general, eight
 *                     language palettes), and the action roles by one rule;
 *   look-record.css   the two family files under the app's selector, less
 *                     the names the app already owns (FAMILY_KEPT_BY_APP).
 *
 * Storybook's roles stay in roles-storybook.css, by hand, because that file
 * also holds the shipped action colours; the test holds its 34 roles and 16
 * scene tokens equal to the record.
 */
import type { Roles } from "./audit";
import { WHITE, BLACK, contrast, luminance, mix } from "./contrast";

/** The 34 colour roles in file order. */
export const SPEC_ROLES = [
  "bg", "surface", "raised", "inset", "text", "text-secondary", "text-muted", "border", "border-strong",
  "accent", "accent-text", "on-accent", "focus", "correct", "correct-bg", "wrong", "wrong-bg", "warning",
  "warning-bg", "hint", "hint-bg", "progress", "progress-track", "disabled", "disabled-bg", "chart-1",
  "chart-2", "chart-3", "selection-bg", "selection-text", "level-new", "level-seen", "level-learning",
  "level-almost",
] as const;

/** The 16 scene tokens: the only colours a drawing may use. */
export const SCENE_TOKENS = [
  "sky", "sky-2", "far", "mid", "ground", "ground-2", "water", "water-line", "leaf", "leaf-2", "trunk", "pale",
  "roof", "warm", "glow", "ink",
] as const;

export type SpecRole = (typeof SPEC_ROLES)[number];
export type SceneToken = (typeof SCENE_TOKENS)[number];
export type SceneTokens = Readonly<Record<SceneToken, string>>;

export interface ContractForm {
  readonly roles: Readonly<Record<SpecRole, string>>;
  readonly scene: SceneTokens;
}

export interface ContractEntry {
  readonly name: string;
  readonly family: "storybook" | "retro";
  readonly kind: "general" | "language";
  readonly light: ContractForm;
  readonly dark: ContractForm;
}

export type Contract = Readonly<Record<string, ContractEntry>>;

/**
 * Action roles: fills with an edge, and the scene-edge colours, which the
 * drawn controls read and the 34 roles do not name. Storybook sets each one
 * (roles-storybook.css). In Retro each is another role or a scene token, by
 * this one rule for every palette (the record's family-retro.css: the action
 * is the accent, the checkpoint is the hint blue, wrong is the wrong red,
 * every label on a fill is on-accent and every edge is the strong border).
 *
 * "Here" uses the glow of each look's sun.
 * The fill can be pale on a light ground, so whatever draws it there has a
 * 2 px line in --t-text. The few forms that need another value are in
 * RETRO_ACTION_EXCEPTIONS.
 */
export const RETRO_ACTION_RULE = {
  "accent-edge": "var(--t-border-strong)",
  "accent-bg": "var(--t-correct-bg)",
  "card-edge": "var(--t-border)",
  "amber-text": "var(--t-warning)",
  current: "var(--sc-glow)",
  "on-current": "var(--sc-ink)",
  "current-edge": "var(--t-border-strong)",
  "current-halo": "color-mix(in srgb, var(--t-warning) 20%, transparent)",
  "current-bg": "var(--t-warning-bg)",
  "on-current-bg": "var(--t-warning)",
  "wrong-fill": "var(--t-wrong)",
  "on-wrong-fill": "var(--t-on-accent)",
  "wrong-edge": "var(--t-border-strong)",
  lake: "var(--t-hint)",
  "on-lake": "var(--t-on-accent)",
  "lake-edge": "var(--t-border-strong)",
  "lake-deep": "var(--sc-water)",
  sil: "var(--sc-far)",
  sky: "var(--sc-sky)",
  sun: "var(--sc-glow)",
} as const;

export type ActionRole = keyof typeof RETRO_ACTION_RULE;
export const ACTION_ROLES = Object.keys(RETRO_ACTION_RULE) as ActionRole[];

/** Where one form's action role is not the rule's. No `appearance`: every one of that mode. */
export const RETRO_ACTION_EXCEPTIONS: readonly {
  readonly appearance?: string;
  readonly mode: "light" | "dark";
  readonly role: ActionRole;
  readonly value: string;
  readonly why: string;
}[] = [
  { mode: "dark", role: "on-current", value: "var(--t-on-accent)", why: "The dark looks keep their label on \"here\"." },
  { appearance: "everforest", mode: "light", role: "on-current", value: "#4d5960", why: "The scene's ink is 4.42:1 on this sun; this is 4.56:1." },
];

export interface RecordRepair {
  readonly appearance: string;
  readonly mode: "light" | "dark";
  readonly role: SpecRole;
  readonly from: string;
  readonly to: string;
  readonly pair: string;
  readonly ratioBefore: number;
  readonly ratioAfter: number;
}

/**
 * The one pair the app audits that the record's own audit does not: a control
 * edge (border-strong) on the raised ground, where a sheet carries controls.
 * A form that fails it has the edge moved by the record's own repair rule
 * (tools/build_tokens.py, repair_role): the least step of 1/255 toward white
 * on a dark ground, or black on a light one, that reaches 3.05:1. Each move
 * is returned, and tokens.test.ts lists them by name.
 */
export function repairForm(appearance: string, mode: "light" | "dark", form: ContractForm): { form: ContractForm; repairs: RecordRepair[] } {
  const from = form.roles["border-strong"];
  const ground = form.roles.raised;
  if (contrast(from, ground) >= 3) return { form, repairs: [] };
  const toward = luminance(ground) < 0.18 ? WHITE : BLACK;
  let to = toward;
  for (let step = 1; step < 256; step++) {
    const candidate = mix(from, toward, step / 255);
    if (contrast(candidate, ground) >= 3.05) {
      to = candidate;
      break;
    }
  }
  return {
    form: { ...form, roles: { ...form.roles, "border-strong": to } },
    repairs: [
      {
        appearance,
        mode,
        role: "border-strong",
        from,
        to,
        pair: "border-strong on raised",
        ratioBefore: contrast(from, ground),
        ratioAfter: contrast(to, ground),
      },
    ],
  };
}

/** The record with its repairs applied: the values the app ships. */
export function shippedForm(contract: Contract, id: string, mode: "light" | "dark"): ContractForm {
  return repairForm(id, mode, contract[id][mode]).form;
}

export function allRepairs(contract: Contract): RecordRepair[] {
  return Object.keys(contract).flatMap((id) =>
    (["light", "dark"] as const).flatMap((mode) => repairForm(id, mode, contract[id][mode]).repairs)
  );
}

export const retroIds = (contract: Contract) => Object.keys(contract).filter((id) => contract[id].family === "retro");

/**
 * A Retro form's roles with the action roles resolved, for the contrast
 * audit. A rule that is not one plain var() (the halo) is left out: it is
 * decoration and no pair reads it.
 */
export function retroRoles(form: ContractForm, id: string, mode: "light" | "dark"): Roles {
  const roles: Record<string, string> = { ...form.roles };
  for (const name of ACTION_ROLES) {
    const exception = RETRO_ACTION_EXCEPTIONS.find(
      (e) => e.role === name && e.mode === mode && (e.appearance === undefined || e.appearance === id)
    );
    const value = exception?.value ?? RETRO_ACTION_RULE[name];
    if (value.startsWith("#")) roles[name] = value;
    const m = /^var\(--(t|sc)-([\w-]+)\)$/.exec(value);
    if (!m) continue;
    roles[name] = m[1] === "t" ? form.roles[m[2] as SpecRole] : form.scene[m[2] as SceneToken];
  }
  return roles;
}

const selector = (id: string, mode: "light" | "dark") =>
  `:root[data-appearance="${id}"]${mode === "dark" ? ".dark" : ":not(.dark)"}`;

const ROLES_HEADER = `/*
 * Retro appearances: colour roles and scene tokens (layer L1) for Gruvbox,
 * Everforest, Tokyo Night, Nord and the eight language palettes, light and
 * dark.
 *
 * GENERATED by lib/appearance/tokens.ts from the design's token record
 * (record/token-contract.json). Do not edit by hand: a value changes in the
 * record, then
 *   UPDATE_ROLES=1 npx vitest run src/lib/appearance/tokens.test.ts
 *
 * Every form passes the contrast audit (lib/appearance/audit.ts). A value
 * that differs from the record is a repair (repairForm), listed in
 * tokens.test.ts.
 */
`;

export function renderRetroCss(contract: Contract): string {
  const blocks: string[] = [];
  for (const id of retroIds(contract)) {
    for (const mode of ["light", "dark"] as const) {
      const form = shippedForm(contract, id, mode);
      const lines = [
        ...SPEC_ROLES.map((name) => `  --t-${name}: ${form.roles[name]};`),
        ...SCENE_TOKENS.map((name) => `  --sc-${name}: ${form.scene[name]};`),
      ];
      blocks.push(`${selector(id, mode)} {\n${lines.join("\n")}\n}`);
    }
  }
  const rule = ACTION_ROLES.map((name) => `  --t-${name}: ${RETRO_ACTION_RULE[name]};`);
  blocks.push(
    `/* Action roles: one rule for every Retro palette (RETRO_ACTION_RULE). */\n` +
      `:root[data-look-family="retro"] {\n${rule.join("\n")}\n}`
  );
  for (const { appearance, mode, role, value, why } of RETRO_ACTION_EXCEPTIONS) {
    const where = appearance ? selector(appearance, mode) : `:root[data-look-family="retro"]${mode === "dark" ? ".dark" : ":not(.dark)"}`;
    blocks.push(`/* ${why} */\n${where} {\n  --t-${role}: ${value};\n}`);
  }
  return `${ROLES_HEADER}\n${blocks.join("\n\n")}\n`;
}

/**
 * Names in the record's family files that the app already owns and keeps:
 * the faces (fonts.css maps a font choice to a self-hosted face), the three
 * text sizes and the spacing scale that shipped screens read by the same
 * names with other values. They wait for the type and layout steps.
 */
export const FAMILY_KEPT_BY_APP: readonly RegExp[] = [/^--font-/, /^--text-(body|h1|display)$/, /^--space-\d+$/];

/** The declarations of a family file's one rule, in order. */
export function familyDeclarations(css: string): Array<[string, string]> {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const body = /\{([^{}]*)\}/.exec(stripped);
  if (!body) throw new Error("A family file holds one rule.");
  const out: Array<[string, string]> = [];
  for (const decl of body[1].split(";")) {
    const colon = decl.indexOf(":");
    if (colon > 0) out.push([decl.slice(0, colon).trim(), decl.slice(colon + 1).trim()]);
  }
  return out;
}

const FAMILY_HEADER = `/*
 * The look families' values of record: shape, type scale, edges, shadows,
 * component colours, sizes and motion (layer L2).
 *
 * GENERATED by lib/appearance/tokens.ts from record/family-storybook.css and
 * record/family-retro.css. Do not edit by hand: a value changes in the
 * record, then
 *   UPDATE_ROLES=1 npx vitest run src/lib/appearance/tokens.test.ts
 *
 * Left out, because the app owns them: the faces (--font-*), the text sizes
 * --text-body, --text-h1 and --text-display, and the spacing scale.
 * look-storybook.css and look-retro.css load after this file and point the
 * app's own shape tokens (--c-*) at these names.
 */
`;

export function renderFamilyCss(families: Readonly<Record<"storybook" | "retro", string>>): string {
  const blocks = (["storybook", "retro"] as const).map((family) => {
    const lines = familyDeclarations(families[family])
      .filter(([name]) => !FAMILY_KEPT_BY_APP.some((kept) => kept.test(name)))
      .map(([name, value]) => `  ${name}: ${value};`);
    return `html:root[data-next-build][data-look-family="${family}"] {\n${lines.join("\n")}\n}`;
  });
  return `${FAMILY_HEADER}\n${blocks.join("\n\n")}\n`;
}
