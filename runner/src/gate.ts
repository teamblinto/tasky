// The merge gate and the approval on GitHub (docs/ai-workflow-phase3-plan.md
// §3). It decides what goes to a live product without a person: what can't be
// read, or isn't certain, never lets a change through. The merge itself, the
// one change at a time and Tasky's "go" (rules 7 and 8) are in review.ts.
import type { RiskReason } from "../../lib/runner.ts";
import { GitHubError, type GitHub, type Pull, type Review } from "./github.ts";
import type { Repo } from "./repo.ts";
import { riskyReasons } from "./risk.ts";
import { checksOf, REQUIRED_CHECKS } from "./ship.ts";

/** GitHub Actions, as an App. */
const ACTIONS = 15368;
/** GitHub's name for where a merge goes: the live site. */
const ENVIRONMENT = "test";
const MAIN = "refs/remotes/origin/main";

export type GateGitHub = Pick<GitHub, "botLogin" | "pull" | "checkRuns" | "reviews" | "rules" | "environment" | "environmentBranches">;
type On = { github: GateGitHub; repo: Pick<Repo, "git" | "rev" | "changeHash">; name: string; number: number; approvers: { id: number }[] };

/** Whether our App made it, from a `tasky/` branch of this repository to `main`. A fork's branch can have the same name. */
export const isOurs = async (github: Pick<GitHub, "botLogin">, name: string, pull: Pull): Promise<boolean> =>
  pull.head.ref.startsWith("tasky/") && pull.head.repo?.full_name.toLowerCase() === name && pull.base.ref === "main" && pull.user?.login === (await github.botLogin());

/** What a person must set on GitHub before anything merges by itself. */
async function missingSettings(github: GateGitHub, name: string): Promise<string[]> {
  const rules = await github.rules(name);
  const missing: string[] = [];
  if (!rules.some((rule) => rule.type === "pull_request")) missing.push("a rule for main that requires a pull request");
  type Checks = { strict_required_status_checks_policy?: unknown; required_status_checks?: { context?: unknown; integration_id?: unknown }[] };
  const strict = rules.filter((rule) => rule.type === "required_status_checks").map((rule) => (rule.parameters ?? {}) as Checks).filter((p) => p.strict_required_status_checks_policy === true);
  const asked = strict.flatMap((p) => p.required_status_checks ?? []).filter((check) => check.integration_id === ACTIONS).map((check) => check.context);
  for (const check of REQUIRED_CHECKS) if (!asked.includes(check)) missing.push(`a rule for main that requires the check "${check}" from GitHub Actions, with branches up to date`);

  const policy = await github.environment(name, ENVIRONMENT).then(
    (environment) => environment.deployment_branch_policy,
    (error: unknown) => {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    },
  );
  const branches = policy?.custom_branch_policies ? await github.environmentBranches(name, ENVIRONMENT) : [];
  if (!branches.length || branches.some((branch) => branch.name !== "main" || branch.type === "tag")) missing.push(`the environment "${ENVIRONMENT}" limited to the branch main`);
  return missing;
}

/** Whether a commit that main is in changes nothing: its files are main's. */
export const isEmpty = async (repo: Pick<Repo, "rev">, commit: string): Promise<boolean> => (await repo.rev(`${commit}^{tree}`)) === (await repo.rev(`${MAIN}^{tree}`));
export const EMPTY = "The pull request is empty: nothing in it differs from main, so there is nothing to merge.";

/** Why the change needs a person, by file. What touches the database comes first, since Tasky keeps 100. */
async function risksOf(repo: On["repo"], commit: string): Promise<RiskReason[]> {
  let raw: string;
  try {
    raw = (await repo.git("diff", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-ext-diff", "--ignore-submodules=none", "--end-of-options", `${MAIN}...${commit}`)).toString();
  } catch {
    // Too large, for example.
    raw = "";
  }
  // `riskyReasons` reads at once, git doesn't: the first pass says what it needs, and one it doesn't name stays unreadable.
  const blobs = new Map<string, Buffer | undefined>();
  riskyReasons(raw, (sha) => void blobs.set(sha, undefined));
  for (const sha of blobs.keys()) blobs.set(sha, await repo.git("cat-file", "blob", sha).catch(() => undefined));
  const risks = riskyReasons(raw, (sha) => blobs.get(sha));
  return [...risks.filter(isDatabase), ...risks.filter((risk) => !isDatabase(risk))];
}
export const isDatabase = ({ file }: RiskReason) => file.startsWith("db/");

/**
 * What the approvers say about exactly the change of `head`: known by the
 * number of their account, never by its name. Each one's newest review that
 * decides counts. `asked`: those that want changes. A dismissed review approves
 * nothing, and an older refusal of the same person stands again.
 */
export async function approval({ github, repo, name, number, approvers }: Omit<On, "github"> & { github: Pick<GitHub, "reviews"> }, head: string): Promise<{ approved: boolean; asked: Review[] }> {
  const deciding = (await github.reviews(name, number)).filter((review) => ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state));
  let mine: string | undefined;
  /** Null: it can't be told. */
  const isThis = async ({ commit_id }: Review): Promise<boolean | null> => {
    if (commit_id === head) return true;
    mine ??= await repo.changeHash(head);
    // The reviewed commit may be gone from GitHub.
    return repo.changeHash(commit_id).then((hash) => hash === mine, () => null);
  };
  let approved = false;
  let doubt = false;
  const asked: Review[] = [];
  for (const { id } of approvers) {
    const at = (review: Review) => Date.parse(review.submitted_at ?? "");
    // By when it was sent: one that was begun first can be sent last.
    const own = deciding.filter((review) => review.user?.id === id).sort((a, b) => at(b) - at(a) || b.id - a.id);
    if (own.some((review) => Number.isNaN(at(review)))) doubt = true;
    const last = own.find((review) => review.state !== "DISMISSED");
    if (last?.state === "CHANGES_REQUESTED") {
      const about = await isThis(last);
      if (about) asked.push(last);
      doubt ||= about === null;
    } else if (last && last === own[0]) approved ||= (await isThis(last)) === true;
  }
  return { approved: approved && !asked.length && !doubt, asked };
}

/** `again`: main, the head, the checks or the pull request moved, so start over. `refused`: a person must set something up. */
export type Verdict = { is: "open"; pull: Pull } | { is: "again" } | { is: "refused"; reason: string } | { is: "risky"; risks: RiskReason[] };

/** Rules 1 to 6, all read fresh. `ready`: the commit the review called so. `fetch` brings GitHub's branches. */
export async function gate(o: On & { branch: string; ready: string; fetch: () => Promise<void> }): Promise<Verdict> {
  const { github, repo, name, number, branch, ready } = o;
  const missing = await missingSettings(github, name);
  if (missing.length) return { is: "refused", reason: `GitHub isn't set up so that a change may merge by itself. It needs: ${missing.join("; ")}.` };

  await o.fetch();
  const behind = await repo.git("rev-list", "--max-count=1", MAIN, `^${ready}`, "--");
  if (behind.length || checksOf(await github.checkRuns(name, ready)) !== "green") return { is: "again" };
  if (await isEmpty(repo, ready)) return { is: "refused", reason: EMPTY };

  const risks = await risksOf(repo, ready);
  if (risks.length && !(await approval(o, ready)).approved) return { is: "risky", risks };

  const pull = await github.pull(name, number);
  const same = pull.state === "open" && pull.head.sha === ready && pull.head.ref === branch && (await isOurs(github, name, pull));
  return same ? { is: "open", pull } : { is: "again" };
}
