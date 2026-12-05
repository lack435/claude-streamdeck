import {
	action,
	type DidReceiveSettingsEvent,
	type JsonValue,
	type KeyAction,
	type SendToPluginEvent,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";
import streamDeck from "@elgato/streamdeck";

import {
	addAntigravityAccounts,
	getCachedAccount,
	getCachedAccounts,
	loadAccounts,
	removeAccount,
	setAlias,
	type StoredAccount,
} from "../accounts";
import { beginCodexLogin, beginLogin, completeLogin } from "../login";
import { colorForPct, renderMessage, renderMulti, renderPercent, type MultiRow } from "../render";
import { poller } from "../usage";

/** Sentinel accountId meaning "stack every logged-in account on one tile". */
export const ALL_ACCOUNTS = "__all__";

/** Sentinel accountId meaning "stack the accounts checked in `accountIds`". */
export const CUSTOM_ACCOUNTS = "__custom__";

export type MetricKind = "session" | "weekly";

export type MetricSettings = {
	accountId?: string;
	/** The chosen accounts when accountId is {@link CUSTOM_ACCOUNTS}. */
	accountIds?: string[];
	metric?: MetricKind;
	/** Optional custom short label shown at the top of the tile. */
	label?: string;
};

/** Messages exchanged with the property inspector. */
type PiMessage =
	| { event: "getAccounts" }
	| { event: "setAlias"; uuid: string; alias: string }
	| { event: "beginLogin"; provider?: "claude" | "codex"; reauth?: boolean }
	| { event: "completeLogin"; code: string; reauth?: boolean }
	| { event: "addAntigravity" }
	| { event: "removeAccount"; uuid: string };

const LABELS: Record<MetricKind, string> = { session: "SESSION", weekly: "WEEK" };

/** Short per-account hint shown on the tile: alias if set, else email local-part. */
function accountSub(acc: StoredAccount | undefined): string {
	if (!acc) {
		return "?";
	}
	return acc.alias?.trim() || acc.email.split("@")[0] || acc.label;
}

@action({ UUID: "com.lack435.claude-code.metric" })
export class MetricAction extends SingletonAction<MetricSettings> {
	/** Currently-visible key instances, so the poller can refresh them all. */
	private static readonly visible = new Map<string, KeyAction<MetricSettings>>();

	override onWillAppear(ev: WillAppearEvent<MetricSettings>): Promise<void> | void {
		if (!ev.action.isKey()) {
			return;
		}
		MetricAction.visible.set(ev.action.id, ev.action);
		return MetricAction.render(ev.action, ev.payload.settings);
	}

	override onWillDisappear(ev: WillDisappearEvent<MetricSettings>): void {
		MetricAction.visible.delete(ev.action.id);
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<MetricSettings>): Promise<void> | void {
		if (!ev.action.isKey()) {
			return;
		}
		return MetricAction.render(ev.action, ev.payload.settings);
	}

	override async onPropertyInspectorDidAppear(): Promise<void> {
		await loadAccounts();
	}

	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, MetricSettings>): Promise<void> {
		const msg = ev.payload as PiMessage;
		switch (msg.event) {
			case "getAccounts":
				await MetricAction.sendAccounts();
				break;
			case "setAlias":
				await setAlias(msg.uuid, msg.alias);
				await MetricAction.sendAccounts();
				await MetricAction.refreshAll();
				break;
			case "beginLogin": {
				if (msg.provider === "codex") {
					const { url, result } = beginCodexLogin();
					await MetricAction.toPi({ event: "loginStarted", url, provider: "codex" });
					// Resolves on its own when the browser hits the localhost callback.
					result
						.then(async (acc) => {
							await MetricAction.toPi({ event: "loginResult", ok: true, label: acc.label, uuid: acc.uuid, reauth: msg.reauth ?? false });
							await MetricAction.sendAccounts();
							void poller.pollAccount(acc.uuid);
						})
						.catch(async (err: unknown) => {
							const message = err instanceof Error ? err.message : String(err);
							streamDeck.logger.warn(`Codex login failed: ${message}`);
							await MetricAction.toPi({ event: "loginResult", ok: false, message });
						});
					break;
				}
				const url = beginLogin();
				await MetricAction.toPi({ event: "loginStarted", url, provider: "claude" });
				break;
			}
			case "completeLogin":
				try {
					const acc = await completeLogin(msg.code);
					await MetricAction.toPi({ event: "loginResult", ok: true, label: acc.label, uuid: acc.uuid, reauth: msg.reauth ?? false });
					await MetricAction.sendAccounts();
					void poller.pollAccount(acc.uuid);
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					streamDeck.logger.warn(`Login failed: ${message}`);
					await MetricAction.toPi({ event: "loginResult", ok: false, message });
				}
				break;
			case "addAntigravity":
				try {
					const added = await addAntigravityAccounts();
					await MetricAction.toPi({ event: "agyResult", ok: true, labels: added.map((a) => a.label) });
					await MetricAction.sendAccounts();
					for (const acc of added) {
						void poller.pollAccount(acc.uuid);
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					streamDeck.logger.warn(`Antigravity add failed: ${message}`);
					await MetricAction.toPi({ event: "agyResult", ok: false, message });
				}
				break;
			case "removeAccount":
				await removeAccount(msg.uuid);
				await MetricAction.sendAccounts();
				await MetricAction.refreshAll();
				break;
		}
	}

	/** Send a message to the currently-visible property inspector. */
	private static async toPi(payload: JsonValue): Promise<void> {
		await streamDeck.ui.current?.sendToPropertyInspector(payload);
	}

	/** Send the account list to the PI (populates the account dropdown). */
	private static async sendAccounts(): Promise<void> {
		const items = getCachedAccounts().map((a) => {
			const prefix = a.provider === "codex" ? "Codex: " : a.provider === "antigravity" ? "Antigravity: " : "";
			return {
				label: prefix + (a.plan ? `${a.label} (${a.plan})` : a.label),
				value: a.uuid,
				alias: a.alias ?? "",
				provider: a.provider ?? "claude",
			};
		});
		await MetricAction.toPi({ event: "getAccounts", items });
	}

	/** Re-render every visible key from the latest poller snapshots. */
	static async refreshAll(): Promise<void> {
		for (const act of MetricAction.visible.values()) {
			const settings = await act.getSettings();
			await MetricAction.render(act, settings);
		}
	}

	private static async render(act: KeyAction<MetricSettings>, settings: MetricSettings): Promise<void> {
		const { metric, accountId } = settings;

		// Tiles left on the removed agents/machines metrics fall back to "set up".
		if (!metric || !(metric in LABELS)) {
			await act.setImage(renderMessage("CLAUDE", "•", "set up"));
			return;
		}

		const label = LABELS[metric];
		if (accountId === ALL_ACCOUNTS || accountId === CUSTOM_ACCOUNTS) {
			await MetricAction.renderCombined(act, metric, label, settings);
			return;
		}

		if (!accountId) {
			await act.setImage(renderMessage(label, "?", "no account"));
			return;
		}

		const account = getCachedAccount(accountId);
		const sub = settings.label || accountSub(account);

		const snap = poller.getSnapshot(accountId);
		if (!snap) {
			const hasError = poller.getError(accountId);
			await act.setImage(renderMessage(label, hasError ? "auth" : "…", sub, hasError ? "#f85149" : undefined));
			return;
		}

		const pct = metric === "weekly" ? snap.weeklyPct : snap.sessionPct;
		if (pct === undefined) {
			// This plan has no session window (e.g. Codex weekly-only plans).
			await act.setImage(renderMessage(label, "—", sub));
			return;
		}
		const severity = metric === "weekly" ? snap.weeklySeverity : snap.sessionSeverity;
		await act.setImage(renderPercent(label, pct, sub, severity));
	}

	/** Render one row per account (all of them, or the settings' custom pick) for the given metric. */
	private static async renderCombined(act: KeyAction<MetricSettings>, metric: MetricKind, label: string, settings: MetricSettings): Promise<void> {
		let accounts = getCachedAccounts();
		const custom = settings.accountId === CUSTOM_ACCOUNTS;
		if (custom) {
			const chosen = new Set(settings.accountIds ?? []);
			accounts = accounts.filter((a) => chosen.has(a.uuid));
		}
		if (accounts.length === 0) {
			await act.setImage(renderMessage(label, "?", custom ? "pick accts" : "no accts"));
			return;
		}
		const rows: MultiRow[] = accounts.map((acc) => {
			const tag = accountSub(acc);
			const snap = poller.getSnapshot(acc.uuid);
			if (!snap) {
				const err = poller.getError(acc.uuid);
				return { tag, value: err ? "auth" : "…", color: err ? "#f85149" : "#484f58" };
			}
			const pct = metric === "weekly" ? snap.weeklyPct : snap.sessionPct;
			if (pct === undefined) {
				return { tag, value: "—", color: "#484f58" };
			}
			const severity = metric === "weekly" ? snap.weeklySeverity : snap.sessionSeverity;
			return { tag, value: `${pct}%`, pct, color: colorForPct(pct, severity) };
		});
		await act.setImage(renderMulti(label, rows));
	}
}
