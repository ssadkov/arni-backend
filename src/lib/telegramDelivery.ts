import { randomBytes } from 'node:crypto';
import { BudgetError } from './budget';
import prisma from './prisma';
import {
	LINK_TTL_MS,
	classifyTelegramHttp,
	deliveryAction,
	deliveryId,
	hashSecret,
	privateStartToken,
	secretMatches,
	summaryAllowed,
	telegramDisplayName,
} from './telegramDeliveryLogic';

type TelegramMessage = {
	text?: string;
	chat?: { id?: number; type?: string };
	from?: { id?: number; username?: string; first_name?: string };
};

export async function startTelegramLink(userId: string) {
	const username = process.env.TELEGRAM_BOT_USERNAME || '';
	if (!process.env.TELEGRAM_BOT_TOKEN || !username) {
		throw new BudgetError('telegram_unconfigured', 'Telegram-бот ещё не подключён.', 503);
	}
	const token = randomBytes(24).toString('base64url');
	const link = await prisma.telegramLink.create({
		data: { userId, tokenHash: hashSecret(token), expiresAt: new Date(Date.now() + LINK_TTL_MS) },
	});
	return {
		status: 'waiting' as const,
		linkId: link.id,
		url: `https://t.me/${username}?start=${token}`,
		expiresAt: link.expiresAt.toISOString(),
	};
}

export async function readTelegramBinding(userId: string) {
	const active = await prisma.telegramBinding.findFirst({ where: { userId, revokedAt: null }, orderBy: { createdAt: 'desc' } });
	if (active) {
		return { status: 'active' as const, bindingId: active.id, name: active.telegramName };
	}
	const link = await prisma.telegramLink.findFirst({
		where: { userId, consumedAt: null, expiresAt: { gt: new Date() } },
		orderBy: { createdAt: 'desc' },
	});
	if (!link) {
		return { status: 'none' as const };
	}
	if (link.chatId) {
		return { status: 'matched' as const, linkId: link.id, name: link.telegramName || 'Telegram' };
	}
	return { status: 'waiting' as const, linkId: link.id };
}

export async function confirmTelegramLink(userId: string, linkId: string) {
	if (!deliveryId(linkId)) {
		throw new BudgetError('telegram_bad_request', 'Некорректная ссылка привязки.', 400);
	}
	const link = await prisma.telegramLink.findFirst({ where: { id: linkId, userId } });
	if (!link || link.consumedAt || link.expiresAt <= new Date() || !link.chatId) {
		throw new BudgetError('telegram_link_invalid', 'Ссылка устарела или ещё не открыта в личном чате.', 409);
	}
	const binding = await prisma.$transaction(async (tx) => {
		await tx.telegramBinding.updateMany({ where: { userId, revokedAt: null }, data: { activeKey: null, revokedAt: new Date() } });
		const created = await tx.telegramBinding.create({
			data: {
				userId,
				activeKey: userId,
				chatId: link.chatId || '',
				telegramUserId: link.telegramUserId || '',
				telegramName: link.telegramName || 'Telegram',
			},
		});
		await tx.telegramLink.update({ where: { id: link.id }, data: { consumedAt: new Date() } });
		return created;
	});
	return { status: 'active' as const, bindingId: binding.id, name: binding.telegramName };
}

export async function revokeTelegramBinding(userId: string) {
	await prisma.telegramBinding.updateMany({ where: { userId, revokedAt: null }, data: { activeKey: null, revokedAt: new Date() } });
	return { status: 'none' as const };
}

export async function deliverTelegramSummary(userId: string, runId: string, bindingId: string, text: string) {
	if (!deliveryId(runId) || !deliveryId(bindingId) || !summaryAllowed(text)) {
		throw new BudgetError('telegram_bad_request', 'Нужны запуск, привязка и сводка до 3000 символов.', 400);
	}
	const textHash = hashSecret(text);
	const now = new Date();
	const binding = await prisma.telegramBinding.findFirst({ where: { id: bindingId, userId } });
	let row = await prisma.telegramDelivery.findUnique({ where: { userId_runId_bindingId: { userId, runId, bindingId } } });
	if (row && row.textHash !== textHash) {
		throw new BudgetError('telegram_conflict', 'Этот запуск уже поставлен в доставку с другой сводкой.', 409);
	}
	const action = deliveryAction(row ? { status: row.status as 'reserved', textHash: row.textHash, retryAt: row.retryAt ? row.retryAt.getTime() : null } : null, textHash, now.getTime());
	if (action.kind === 'conflict') {
		throw new BudgetError('telegram_conflict', 'Этот запуск уже поставлен в доставку с другой сводкой.', 409);
	}
	if (action.kind === 'return') {
		return { status: action.status === 'unknown' ? 'unknown' : action.status, retryAfter: action.retryAfter || 0 };
	}
	if (!binding || binding.revokedAt) {
		row = await remember(userId, runId, bindingId, textHash, row?.id, 'failed', 'revoked', null);
		return { status: 'failed' as const, error: 'Привязка отозвана. Старое сообщение в новый чат не отправляется.' };
	}
	if (!row) {
		try {
			row = await prisma.telegramDelivery.create({ data: { userId, runId, bindingId, textHash, status: 'reserved' } });
		} catch (error) {
			if ((error as { code?: string }).code !== 'P2002') {
				throw error;
			}
			row = await prisma.telegramDelivery.findUniqueOrThrow({ where: { userId_runId_bindingId: { userId, runId, bindingId } } });
			if (row.textHash !== textHash) {
				throw new BudgetError('telegram_conflict', 'Этот запуск уже поставлен в доставку с другой сводкой.', 409);
			}
			const again = deliveryAction({ status: row.status as 'reserved', textHash: row.textHash, retryAt: row.retryAt ? row.retryAt.getTime() : null }, textHash, Date.now());
			if (again.kind !== 'send') {
				return { status: again.kind === 'return' && again.status === 'unknown' ? 'unknown' : row.status, retryAfter: again.kind === 'return' ? again.retryAfter || 0 : 0 };
			}
		}
	}
	const claimed = await prisma.telegramDelivery.updateMany({
		where: {
			id: row.id,
			textHash,
			status: { in: ['reserved', 'failed', 'retry'] },
			OR: [{ retryAt: null }, { retryAt: { lte: now } }],
		},
		data: { status: 'sending', errorCode: null, retryAt: null },
	});
	if (claimed.count !== 1) {
		const current = await prisma.telegramDelivery.findUniqueOrThrow({ where: { id: row.id } });
		const held = deliveryAction({ status: current.status as 'sent', textHash: current.textHash, retryAt: current.retryAt ? current.retryAt.getTime() : null }, textHash, Date.now());
		return { status: held.kind === 'return' ? (held.status === 'sending' ? 'unknown' : held.status) : current.status, retryAfter: held.kind === 'return' ? held.retryAfter || 0 : 0 };
	}
	const outcome = await postTelegram(binding.chatId, text);
	const retryAt = outcome.retryAfter ? new Date(Date.now() + outcome.retryAfter * 1000) : null;
	await prisma.telegramDelivery.update({ where: { id: row.id }, data: { status: outcome.status, errorCode: outcome.errorCode || null, retryAt } });
	return { status: outcome.status, retryAfter: outcome.retryAfter || 0, error: outcome.status === 'failed' ? 'Telegram отклонил сообщение.' : '' };
}

export async function acceptTelegramUpdate(header: string | null, update: { update_id?: number; message?: TelegramMessage }) {
	const secret = process.env.TELEGRAM_WEBHOOK_SECRET || '';
	if (!secret || !process.env.TELEGRAM_BOT_TOKEN) {
		throw new BudgetError('telegram_unconfigured', 'Telegram-бот ещё не подключён.', 503);
	}
	if (!secretMatches(header, secret)) {
		throw new BudgetError('telegram_webhook', 'Неверный секрет webhook.', 401);
	}
	if (typeof update?.update_id !== 'number') {
		return;
	}
	try {
		await prisma.telegramUpdate.create({ data: { updateId: BigInt(update.update_id) } });
	} catch (error) {
		if ((error as { code?: string }).code === 'P2002') {
			return;
		}
		throw error;
	}
	const token = privateStartToken(update.message);
	if (!token || typeof update.message?.chat?.id !== 'number') {
		return;
	}
	const link = await prisma.telegramLink.findUnique({ where: { tokenHash: hashSecret(token) } });
	const chatId = String(update.message.chat.id);
	if (!link || link.consumedAt || link.expiresAt <= new Date()) {
		await reply(chatId, 'Ссылка недействительна. Запросите новую в Arni.');
		return;
	}
	if (!link.chatId) {
		await prisma.telegramLink.update({
			where: { id: link.id },
			data: {
				chatId,
				telegramUserId: update.message.from?.id != null ? String(update.message.from.id) : '',
				telegramName: telegramDisplayName(update.message.from),
			},
		});
	}
	await reply(chatId, 'Откройте Arni и подтвердите привязку.');
}

async function remember(userId: string, runId: string, bindingId: string, textHash: string, id: string | undefined, status: string, errorCode: string, retryAt: Date | null) {
	if (!id) {
		try {
			return await prisma.telegramDelivery.create({ data: { userId, runId, bindingId, textHash, status, errorCode, retryAt } });
		} catch (error) {
			if ((error as { code?: string }).code !== 'P2002') {
				throw error;
			}
		}
	}
	const current = await prisma.telegramDelivery.findUniqueOrThrow({ where: { userId_runId_bindingId: { userId, runId, bindingId } } });
	if (current.textHash !== textHash) {
		throw new BudgetError('telegram_conflict', 'Этот запуск уже поставлен в доставку с другой сводкой.', 409);
	}
	if (current.status === 'sent' || current.status === 'unknown') {
		return current;
	}
	return prisma.telegramDelivery.update({ where: { id: current.id }, data: { status, errorCode, retryAt } });
}

async function postTelegram(chatId: string, text: string) {
	const token = process.env.TELEGRAM_BOT_TOKEN || '';
	try {
		const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ chat_id: chatId, text }),
			signal: AbortSignal.timeout(20_000),
		});
		return classifyTelegramHttp(response.status, await response.text());
	} catch {
		return { status: 'unknown' as const, errorCode: 'no_response' };
	}
}

async function reply(chatId: string, text: string) {
	try {
		await postTelegram(chatId, text);
	} catch {
		// The binding is already recorded. A missed hint in Telegram can be repeated from Arni.
	}
}
