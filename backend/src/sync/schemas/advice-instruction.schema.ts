import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose"
import { Document, Types } from "mongoose"

export type AdviceInstructionDocument = AdviceInstruction & Document<Types.ObjectId>

@Schema({ timestamps: true, collection: "advice_instructions" })
export class AdviceInstruction {
  @Prop({ type: Types.ObjectId, ref: "Clinic", required: true })
  clinicId: Types.ObjectId

  @Prop({ type: String, required: true, trim: true })
  entryId: string

  @Prop({ type: String, required: true, trim: true, maxlength: 2000 })
  text: string

  @Prop({ type: Boolean, required: true, default: false })
  isDeleted: boolean

  @Prop({ type: Number, required: true, default: 1 })
  version: number

  @Prop({ type: Types.ObjectId, ref: "Doctor", required: true })
  createdBy: Types.ObjectId

  @Prop({ type: Types.ObjectId, ref: "Doctor", required: true })
  updatedBy: Types.ObjectId

  createdAt?: Date
  updatedAt?: Date
}

export const AdviceInstructionSchema =
  SchemaFactory.createForClass(AdviceInstruction)

AdviceInstructionSchema.index(
  { clinicId: 1, entryId: 1 },
  { unique: true, name: "uniq_clinic_advice_entry" },
)
AdviceInstructionSchema.index({ clinicId: 1, isDeleted: 1, updatedAt: -1 })
