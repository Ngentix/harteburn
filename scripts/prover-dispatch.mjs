/**
 * The Prover's dispatch prompt (rc-security piece 4, PRD-RC-SECURITY-4 A1): the commit it judged and
 * every changed file's sha256, in the prompt itself as securityPrompt does, so the run names exactly
 * what it judged. files: [[path, sha256 of its bytes, or null when removed]];
 * swarm: { steps: [a, b], of: N } for one member of a reading swarm; brief: the brief it follows.
 */
const PROVER_FILES_HEAD = "Changed files and their sha256 at the head commit:";
export const proverPrompt = (base, head, files = [], swarm = null, brief = "") =>
  `${brief ? `Read ${brief} and follow it. ` : ""}Mode: after. --base ${base} --head ${head}${swarm ? ` --steps ${swarm.steps[0]}-${swarm.steps[1]} of ${swarm.of}` : ""}\n\n${PROVER_FILES_HEAD}${files.map(([p, s]) => `\n- ${JSON.stringify(p)} ${s ?? "removed"}`).join("")}`;
