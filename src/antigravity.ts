import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Google Antigravity usage, read by shelling out to the locally installed `agy`
 * CLI (`agy usage --json`). agy owns its own sign-in, so there is no OAuth here:
 * the plugin shows whatever account agy is logged into on this machine.
 *
 * agy reports quota per model group (e.g. "Gemini Models", "Claude and GPT
 * models"), each with a weekly and a 5-hour bucket. Each group becomes one
 * plugin "account" so it can sit on its own tile or a combined tile row.
 */

export type AgyBucket = { id?: string; window?: string; remaining_fraction?: number; reset_time?: string };
export type AgyGroup = { name: string; buckets: AgyBucket[] };

type AgyUsageJson = {
	status?: string;
	response?: string;
	command?: { data?: { groups?: AgyGroup[] } };
};

/** Results are cached briefly so polling several group-accounts spawns agy once. */
const CACHE_MS = 30_000;
let cached: { at: number; groups: AgyGroup[] } | undefined;
let inflight: Promise<AgyGroup[]> | undefined;

/** The agy executable: its default per-user install, else whatever is on PATH. */
function agyPath(): string {
	const local = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe") : "";
	return local && existsSync(local) ? local : "agy";
}

function runAgyUsage(): Promise<AgyGroup[]> {
	return new Promise((resolve, reject) => {
		// Every agy start also launches agy's background auto-updater, which opens its own
		// visible console (windowsHide doesn't reach it): an empty window that steals focus
		// on each poll. Disable it; agy only honours the string "true" ("1" is ignored).
		const env = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
		execFile(agyPath(), ["usage", "--json"], { timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024, env }, (err, stdout) => {
			if (err) {
				const code = (err as NodeJS.ErrnoException).code;
				reject(new Error(code === "ENOENT" ? "agy CLI not found" : `agy usage failed: ${err.message}`));
				return;
			}
			try {
				// Ignore anything agy prints before the JSON object.
				const data = JSON.parse(stdout.slice(stdout.indexOf("{"))) as AgyUsageJson;
				const groups = data.command?.data?.groups;
				if (data.status !== "SUCCESS" || !groups?.length) {
					reject(new Error(`agy usage: ${data.response?.trim() || data.status || "no quota data"}`));
					return;
				}
				resolve(groups);
			} catch {
				reject(new Error("agy usage returned unparseable output"));
			}
		});
	});
}

/** All model groups agy reports, from a short-lived cache. */
export async function getAgyGroups(): Promise<AgyGroup[]> {
	if (cached && Date.now() - cached.at < CACHE_MS) {
		return cached.groups;
	}
	inflight ??= runAgyUsage()
		.then((groups) => {
			cached = { at: Date.now(), groups };
			return groups;
		})
		.finally(() => (inflight = undefined));
	return inflight;
}

/** Stable key for a group, from its bucket ids ("gemini-weekly" → "gemini", "3p-5h" → "3p"). */
export function agyGroupKey(group: AgyGroup): string {
	const id = group.buckets.find((b) => b.id)?.id ?? group.name;
	return id.replace(/-(weekly|5h)$/i, "").toLowerCase();
}

/** Short tile tag for a group: "Gemini Models" → "Gemini", "Claude and GPT models" → "Claude". */
export function agyGroupTag(group: AgyGroup): string {
	return group.name.split(/\s+/)[0] || group.name;
}

/** Percent used (0–100) for a bucket, from agy's remaining fraction. */
export function agyUsedPct(bucket: AgyBucket | undefined): number | undefined {
	if (typeof bucket?.remaining_fraction !== "number") {
		return undefined;
	}
	return Math.round(Math.max(0, Math.min(1, 1 - bucket.remaining_fraction)) * 100);
}

/** ISO reset time, dropping agy's epoch-zero placeholder for untouched buckets. */
export function agyResetsAt(bucket: AgyBucket | undefined): string | undefined {
	const t = bucket?.reset_time;
	return t && Date.parse(t) > 0 ? t : undefined;
}
