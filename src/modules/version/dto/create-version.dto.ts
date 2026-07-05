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

  // Structured TailoredData this version was rendered from (null/absent for raw PDF uploads).
  @IsOptional()
  content?: Prisma.InputJsonValue | null;

  // Layout theme this version was rendered with (null/absent for raw PDF uploads).
  @IsOptional()
  @IsString()
  themeId?: string | null;
}
