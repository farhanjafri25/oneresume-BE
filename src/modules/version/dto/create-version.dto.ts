import { IsOptional, IsString, IsUUID } from 'class-validator';
import { Prisma } from '@prisma/client';

export class CreateVersionDto {
  @IsUUID()
  variantId: string;

  @IsString()
  fileUrl: string;

  @IsString()
  publicId: string;

  // Optional cached ATS scan report carried over when reverting to a prior version.
  @IsOptional()
  atsReport?: Prisma.InputJsonValue | null;
}
