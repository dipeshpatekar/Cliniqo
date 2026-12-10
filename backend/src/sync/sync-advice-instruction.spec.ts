import { describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { SyncService } from './sync.service.js';
import {
  SyncActionType,
  SyncEntityType,
} from './schemas/sync-change-feed.schema.js';

function makeSyncService(
  changeFeedModel: any = { find: vi.fn() },
  counterModel: any = { findOne: vi.fn() },
) {
  return new SyncService(
    { startSession: vi.fn() } as any,
    changeFeedModel,
    counterModel,
    {} as any,
    { findOne: vi.fn(), findOneAndUpdate: vi.fn(), updateOne: vi.fn() } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { findOne: vi.fn(), find: vi.fn() } as any,
  );
}

describe('SyncService reusable advice local-only policy', () => {
  it('rejects legacy reusable advice uploads without opening a Mongo transaction', async () => {
    const clinicId = new Types.ObjectId();
    const doctorId = new Types.ObjectId();
    const startSession = vi.fn();
    const adviceModel = { findOne: vi.fn(), find: vi.fn() };
    const service = new SyncService(
      { startSession } as any,
      {} as any,
      {} as any,
      {} as any,
      { findOne: vi.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      adviceModel as any,
    );

    const response = await service.push(clinicId, doctorId, {
      mutations: [
        {
          outboxId: 'outbox-advice-legacy',
          entityType: SyncEntityType.ADVICE_INSTRUCTION,
          entityId: 'advice-local',
          action: SyncActionType.CREATE,
          idempotencyKey: 'advice-legacy-idempotency',
          clientVersion: 1,
          payload: { text: 'Drink fluids and rest', isDeleted: false },
        },
      ],
    });

    expect(response.results).toMatchObject([
      {
        status: 'REJECTED',
        entityType: SyncEntityType.ADVICE_INSTRUCTION,
        entityId: 'advice-local',
        error: 'Reusable advice is stored locally and is not synchronized.',
      },
    ]);
    expect(startSession).not.toHaveBeenCalled();
    expect(adviceModel.findOne).not.toHaveBeenCalled();
    expect(adviceModel.find).not.toHaveBeenCalled();
  });

  it('does not return stale advice feed entries and paginates syncable records', async () => {
    const clinicId = new Types.ObjectId();
    const records = [
      {
        seq: 5,
        entityType: SyncEntityType.PATIENT,
        entityId: 'patient-1',
        clientEntityId: 'patient-1',
        action: SyncActionType.UPDATE,
        version: 2,
        payload: { name: 'Patient One' },
        committedAt: new Date('2026-12-10T10:00:00Z'),
        actorDoctorId: new Types.ObjectId(),
      },
      {
        seq: 6,
        entityType: SyncEntityType.INVOICE,
        entityId: 'invoice-1',
        clientEntityId: 'invoice-1',
        action: SyncActionType.UPDATE,
        version: 1,
        payload: {},
        committedAt: new Date('2026-12-10T10:01:00Z'),
        actorDoctorId: new Types.ObjectId(),
      },
    ];
    const queryBuilder = {
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(records),
    };
    const changeFeedModel = { find: vi.fn().mockReturnValue(queryBuilder) };
    const counterModel = { findOne: vi.fn().mockResolvedValue({ lastSeq: 8 }) };
    const service = makeSyncService(changeFeedModel, counterModel);

    const response = await service.pull(clinicId, { sinceSeq: 4, limit: 1 });

    expect(changeFeedModel.find).toHaveBeenCalledWith({
      clinicId,
      seq: { $gt: 4 },
      entityType: { $ne: SyncEntityType.ADVICE_INSTRUCTION },
    });
    expect(queryBuilder.limit).toHaveBeenCalledWith(2);
    expect(response.changes).toHaveLength(1);
    expect(response.changes[0].entityType).toBe(SyncEntityType.PATIENT);
    expect(response.hasMore).toBe(true);
    expect(response.currentSeq).toBe(8);
  });
});
