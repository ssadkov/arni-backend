import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { AMAZON_IMAGE_BONUS_MODELS, setAmazonBonusModel } from '@/lib/amazonBonusModels';
import prisma from '@/lib/prisma';

export async function POST(req: NextRequest) {
	const denied = requireAdmin(req);
	if (denied) {
		return denied;
	}

	const body = await req.json().catch(() => ({}));
	const id = typeof body?.id === 'string' ? body.id.trim() : '';
	const hasEnabled = typeof body?.enabled === 'boolean';
	const hasAmazonBonus = typeof body?.amazonBonus === 'boolean';
	if (!id || (!hasEnabled && !hasAmazonBonus)) {
		return NextResponse.json({ error: 'id and enabled or amazonBonus are required' }, { status: 400 });
	}

	try {
		if (hasAmazonBonus) {
			const isImageModel = (AMAZON_IMAGE_BONUS_MODELS as readonly string[]).includes(id);
			if (!isImageModel) {
				const exists = await prisma.bedrockModel.findUnique({ where: { id }, select: { id: true } });
				if (!exists) {
					return NextResponse.json({ error: 'Model not found' }, { status: 404 });
				}
			}
			await setAmazonBonusModel(id, body.amazonBonus);
		}
		if (hasEnabled) {
			const model = await prisma.bedrockModel.update({
				where: { id },
				data: { enabled: body.enabled },
			});
			return NextResponse.json({ id: model.id, enabled: model.enabled, ...(hasAmazonBonus ? { amazonBonus: body.amazonBonus } : {}) });
		}
		return NextResponse.json({ id, amazonBonus: body.amazonBonus });
	} catch {
		return NextResponse.json({ error: 'Model not found' }, { status: 404 });
	}
}
