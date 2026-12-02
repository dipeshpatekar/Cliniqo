import { describe, expect, it, vi } from "vitest"
import { Types } from "mongoose"
import { SyncService } from "./sync.service.js"
import { SyncActionType, SyncEntityType } from "./schemas/sync-change-feed.schema.js"

describe("SyncService reusable advice deduplication", () => {
  it("maps an offline duplicate to the existing clinic entry", async () => {
    const clinicId = new Types.ObjectId()
    const doctorId = new Types.ObjectId()
    const canonicalId = new Types.ObjectId()
    const canonicalEntry = {
      _id: canonicalId,
      entryId: "advice-canonical",
      text: "Drink extra fluids and rest",
      version: 3,
    }
    const session = {
      withTransaction: vi.fn(async (callback: () => Promise<void>) => {
        await callback()
      }),
      endSession: vi.fn(),
    }
    const adviceModel = {
      findOne: vi.fn().mockResolvedValue(null),
      find: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([canonicalEntry]),
      }),
    }
    const service = new SyncService(
      { startSession: vi.fn().mockResolvedValue(session) } as any,
      { create: vi.fn(), find: vi.fn() } as any,
      { findOneAndUpdate: vi.fn(), findOne: vi.fn() } as any,
      { create: vi.fn() } as any,
      {
        findOne: vi.fn().mockResolvedValue(null),
        findOneAndUpdate: vi.fn(),
        updateOne: vi.fn(),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      adviceModel as any,
    )

    const response = await service.push(clinicId, doctorId, {
      mutations: [
        {
          outboxId: "outbox-advice-duplicate",
          entityType: SyncEntityType.ADVICE_INSTRUCTION,
          entityId: "advice-offline-copy",
          action: SyncActionType.CREATE,
          idempotencyKey: "advice-duplicate-idempotency",
          clientVersion: 1,
          payload: {
            text: "  DRINK   extra fluids and rest  ",
            isDeleted: false,
          },
        },
      ],
    })

    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      status: "APPLIED",
      entityId: "advice-offline-copy",
      serverId: canonicalId.toString(),
      serverVersion: 3,
    })
    expect(adviceModel.find).toHaveBeenCalledWith(
      { clinicId, isDeleted: false },
      null,
      { session },
    )
  })
})
