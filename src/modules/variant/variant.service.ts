import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateVariantDto } from './dto/create-variant.dto';
import { VersionService } from '../version/version.service';

@Injectable()
export class VariantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versionService: VersionService,
  ) {}

  async create(dto: CreateVariantDto) {
    // Verify resume exists
    const resume = await this.prisma.resume.findUnique({ where: { id: dto.resumeId } });
    if (!resume) throw new NotFoundException('Resume not found');

    // Slug must be unique within this resume
    const existing = await this.prisma.variant.findUnique({
      where: { resumeId_slug: { resumeId: dto.resumeId, slug: dto.slug } },
    });
    if (existing) throw new ConflictException(`Variant "${dto.slug}" already exists for this resume`);

    return this.prisma.variant.create({
      data: {
        resumeId: dto.resumeId,
        slug: dto.slug,
        isDefault: dto.isDefault ?? false,
      },
    });
  }

  async findByResumeId(resumeId: string) {
    const variants = await this.prisma.variant.findMany({
      where: { resumeId },
      include: {
        versions: { orderBy: { versionNumber: 'desc' } },
      },
      orderBy: { slug: 'asc' },
    });
    return variants.map((variant) => ({
      ...variant,
      versions: variant.versions.map(withVersionLabel),
    }));
  }

  async findById(id: string) {
    const variant = await this.prisma.variant.findUnique({
      where: { id },
      include: { versions: { orderBy: { versionNumber: 'desc' } } },
    });
    if (!variant) throw new NotFoundException('Variant not found');
    return {
      ...variant,
      versions: variant.versions.map(withVersionLabel),
    };
  }

  /**
   * Reverts a variant to a previous version by appending a NEW version that
   * reuses the target version's stored file. History is append-only — nothing
   * is deleted or mutated. The new version gets the next sequential
   * versionNumber, so the frontend (which treats max(versionNumber) as active)
   * automatically promotes it.
   *
   * The target file is referenced, not copied: link resolution is by
   * versionNumber and stored files are only deleted en masse when the whole
   * resume is deleted, so reuse can never orphan the reverted version's file.
   */
  async revertToVersion(
    resumeId: string,
    variantId: string,
    versionId: string,
    userId: string,
  ) {
    // 1. Resume must exist and be owned by the caller.
    const resume = await this.prisma.resume.findUnique({ where: { id: resumeId } });
    if (!resume) throw new NotFoundException('Not found');
    if (resume.userId !== userId) throw new ForbiddenException('Forbidden');

    // 2. Variant must exist and belong to the resume.
    const variant = await this.prisma.variant.findFirst({
      where: { id: variantId, resumeId },
    });
    if (!variant) throw new NotFoundException('Not found');

    // 3. Target version must exist...
    const target = await this.prisma.version.findUnique({ where: { id: versionId } });
    if (!target) throw new NotFoundException('Not found');
    // ...and belong to this variant.
    if (target.variantId !== variantId) {
      throw new BadRequestException('Version does not belong to the variant');
    }

    // 4. Append a new version reusing the target's file. VersionService.create
    //    atomically assigns max(versionNumber) + 1 for the variant.
    const created = await this.versionService.create({
      variantId,
      fileUrl: target.fileUrl,
      publicId: target.publicId,
      atsReport: target.atsReport,
      content: target.content,
      themeId: target.themeId,
    });

    return withVersionLabel(created);
  }
}

/** Adds a string `versionLabel` (e.g. "v3") derived from the numeric versionNumber. */
function withVersionLabel<T extends { versionNumber: number }>(version: T) {
  return { ...version, versionLabel: `v${version.versionNumber}` };
}
