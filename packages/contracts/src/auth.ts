import { z } from './zod.js';
import { IsoDateTimeSchema, UuidSchema } from './primitives.js';
import { PlayerDTOSchema } from './entities.js';

export const RegisterDeviceRequestSchema = z
  .object({
    gameId: UuidSchema,
    label: z.string().trim().min(1).max(40),
  })
  .openapi('RegisterDeviceRequest');
export type RegisterDeviceRequest = z.infer<typeof RegisterDeviceRequestSchema>;

export const RegisterDeviceResponseSchema = z
  .object({
    deviceId: UuidSchema,
    gameId: UuidSchema,
    deviceCredential: z.string().min(32),
    registeredAt: IsoDateTimeSchema,
  })
  .openapi('RegisterDeviceResponse');
export type RegisterDeviceResponse = z.infer<typeof RegisterDeviceResponseSchema>;

export const CreateSessionRequestSchema = z
  .object({
    gameId: UuidSchema,
    deviceId: UuidSchema,
    deviceCredential: z.string().min(32).max(512),
  })
  .openapi('CreateSessionRequest');
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const SessionDeviceSchema = z
  .object({
    id: UuidSchema,
    gameId: UuidSchema,
    label: z.string(),
  })
  .openapi('SessionDevice');

export const CreateSessionResponseSchema = z
  .object({
    token: z.string().min(16),
    expiresAt: IsoDateTimeSchema,
    serverTime: IsoDateTimeSchema,
    device: SessionDeviceSchema,
    player: PlayerDTOSchema.nullable(),
    stateVersion: z.number().int().nullable(),
  })
  .openapi('CreateSessionResponse');
export type CreateSessionResponse = z.infer<typeof CreateSessionResponseSchema>;

export const DeviceDTOSchema = z
  .object({
    id: UuidSchema,
    gameId: UuidSchema,
    label: z.string(),
    boundAt: IsoDateTimeSchema,
    boundVia: z.enum(['claim', 'pairing']),
    lastSeenAt: IsoDateTimeSchema.nullable(),
    isCurrent: z.boolean(),
  })
  .openapi('Device');
export type DeviceDTO = z.infer<typeof DeviceDTOSchema>;

export const DeviceListResponseSchema = z
  .object({
    devices: z.array(DeviceDTOSchema),
  })
  .openapi('DeviceListResponse');
export type DeviceListResponse = z.infer<typeof DeviceListResponseSchema>;

export const RevokeDeviceResponseSchema = z
  .object({
    revokedDeviceId: UuidSchema,
    stateVersion: z.number().int(),
    serverTime: IsoDateTimeSchema,
  })
  .openapi('RevokeDeviceResponse');
export type RevokeDeviceResponse = z.infer<typeof RevokeDeviceResponseSchema>;
