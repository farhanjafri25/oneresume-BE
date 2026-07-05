import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  buildTimeline,
  classifyDevice,
  parseBrowser,
  parseReferer,
  rangeToStartDate,
} from '../analytics/analytics.util';
import { CreateResumeDto } from './dto/create-resume.dto';
import { UpdateResumeDto } from './dto/update-resume.dto';
import { CreateVariantDto } from './dto/create-variant.dto';
import { UploadService } from '../upload/upload.service';
import { AiService } from './ai.service';
import { PdfGeneratorService } from './pdf-generator.service';

@Injectable()
export class ResumeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uploadService: UploadService,
    private readonly aiService: AiService,
    private readonly pdfGeneratorService: PdfGeneratorService,
  ) {}

  async create(dto: CreateResumeDto) {
    // Verify user exists
    const user = await this.prisma.user.findUnique({ where: { id: dto.userId } });
    if (!user) throw new NotFoundException('User not found');

    // Find or create based on userId and slug
    const existing = await this.prisma.resume.findUnique({
      where: {
        userId_slug: {
          userId: dto.userId,
          slug: dto.slug,
        },
      },
      include: { variants: true },
    });

    if (existing) {
      return existing;
    }

    const resume = await this.prisma.resume.create({
      data: {
        userId: dto.userId,
        slug: dto.slug,
        title: dto.title || 'Master Resume',
      },
    });

    // Auto-create a default variant
    await this.prisma.variant.create({
      data: {
        resumeId: resume.id,
        slug: 'default',
        isDefault: true,
      },
    });

    return this.prisma.resume.findUnique({
      where: { id: resume.id },
      include: { variants: true },
    });
  }

  async findByUserId(userId: string) {
    const resumes = await this.prisma.resume.findMany({
      where: { userId },
      include: { variants: { include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } } },
      orderBy: { createdAt: 'desc' },
    });

    // One aggregate query attaches a lightweight view count per card (not N+1).
    const viewCounts = await this.prisma.viewLog.groupBy({
      by: ['resumeId'],
      where: { resume: { userId }, action: 'VIEW' },
      _count: { _all: true },
    });
    const countByResume = new Map(
      viewCounts.map((row) => [row.resumeId, row._count._all]),
    );

    return resumes.map((resume) => ({
      ...resume,
      totalViews: countByResume.get(resume.id) ?? 0,
    }));
  }

  async findById(id: string) {
    const resume = await this.prisma.resume.findUnique({
      where: { id },
      include: { variants: { include: { versions: { orderBy: { versionNumber: 'desc' } } } } },
    });
    if (!resume) throw new NotFoundException('Resume not found');
    return resume;
  }

  async delete(id: string) {
    const resume = await this.prisma.resume.findUnique({
      where: { id },
      include: { variants: { include: { versions: true } } },
    });
    if (!resume) throw new NotFoundException('Resume not found');

    // Collect all UploadThing file keys (publicId)
    const fileKeys = resume.variants.flatMap((variant) =>
      variant.versions.map((version) => version.publicId),
    );

    // Delete files from S3 asynchronously
    if (fileKeys.length > 0) {
      await this.uploadService.deleteFiles(fileKeys);
    }

    return this.prisma.resume.delete({ where: { id } });
  }

  async getAnalytics(resumeId: string, userId: string) {
    // Verify the resume belongs to the user
    const resume = await this.prisma.resume.findFirst({
      where: { id: resumeId, userId },
    });
    if (!resume) throw new NotFoundException('Resume not found');

    const logs = await this.prisma.viewLog.findMany({
      where: { resumeId },
      orderBy: { viewedAt: 'desc' },
    });

    const viewLogs = logs.filter((log) => log.action === 'VIEW');
    const downloadLogs = logs.filter((log) => log.action === 'DOWNLOAD');

    // Calculate stats
    const totalViews = viewLogs.length;
    const totalDownloads = downloadLogs.length;
    const uniqueIps = new Set(viewLogs.map((log) => log.ipAddress).filter(Boolean));
    const uniqueViews = uniqueIps.size;

    // 1. Group Views by Referrer
    const referrers: Record<string, number> = {};
    viewLogs.forEach((log) => {
      const ref = parseReferer(log.referer);
      referrers[ref] = (referrers[ref] || 0) + 1;
    });

    // 2. Group Views by Device Type
    let mobile = 0, desktop = 0, tablet = 0;
    viewLogs.forEach((log) => {
      const device = classifyDevice(log.userAgent);
      if (device === 'mobile') mobile++;
      else if (device === 'tablet') tablet++;
      else desktop++;
    });

    // 3. Group Views by Day (Last 30 Days Timeline)
    const timelineStart = rangeToStartDate('30d')!;
    const timeline = buildTimeline(viewLogs, timelineStart, new Date());

    // 4. Group Views by Campaign/Role label
    const campaigns: Record<string, number> = {};
    viewLogs.forEach((log) => {
      const label = log.label || 'Default / Generic Link';
      campaigns[label] = (campaigns[label] || 0) + 1;
    });

    return {
      summary: { totalViews, totalDownloads, uniqueViews, desktop, mobile, tablet },
      referrers: Object.entries(referrers).map(([source, count]) => ({ source, count })),
      timeline,
      campaigns: Object.entries(campaigns).map(([label, count]) => ({ label, count })),
      recentLogs: viewLogs.slice(0, 15).map((log) => ({
        id: log.id,
        viewedAt: log.viewedAt,
        country: log.country,
        referer: parseReferer(log.referer),
        browser: parseBrowser(log.userAgent),
        label: log.label,
      })),
    };
  }

  async rename(resumeId: string, userId: string, dto: UpdateResumeDto) {
    // Ownership check before mutating.
    const resume = await this.prisma.resume.findFirst({
      where: { id: resumeId, userId },
    });
    if (!resume) throw new NotFoundException('Resume not found');

    await this.prisma.resume.update({
      where: { id: resumeId },
      data: { title: dto.title },
    });

    return this.findById(resumeId);
  }

  async reviewResume(resumeId: string, jd: string, userId: string) {
    const resume = await this.prisma.resume.findFirst({
      where: { id: resumeId, userId },
      include: { variants: { include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } } },
    });
    if (!resume) throw new NotFoundException('Resume not found');

    const defaultVariant = resume.variants.find((v) => v.slug === 'default');
    const latestVersion = defaultVariant?.versions?.[0];
    if (!latestVersion) throw new BadRequestException('No PDF uploaded yet. Please upload a PDF before using the AI Reviewer.');

    return this.aiService.reviewResumeAgainstJd(latestVersion.fileUrl, jd);
  }

  async generalScanResume(resumeId: string, userId: string) {
    const resume = await this.prisma.resume.findFirst({
      where: { id: resumeId, userId },
      include: { variants: { include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } } },
    });
    if (!resume) throw new NotFoundException('Resume not found');

    const defaultVariant = resume.variants.find((v) => v.slug === 'default');
    const latestVersion = defaultVariant?.versions?.[0];
    if (!latestVersion) throw new BadRequestException('No PDF uploaded yet. Please upload a PDF before using the AI Reviewer.');

    // If a scan report is already cached on this version, return it directly
    if (latestVersion.atsReport) {
      return latestVersion.atsReport;
    }

    const scanResult = await this.aiService.generalResumeScan(latestVersion.fileUrl);

    // Cache the result in the database on this specific Version
    await this.prisma.version.update({
      where: { id: latestVersion.id },
      data: { atsReport: scanResult },
    });

    return scanResult;
  }

  /**
   * Returns the resume's current editable content (structured TailoredData) plus the
   * theme it was rendered with, for prefilling the resume editor.
   *
   * "Current content" is resolved from the version data itself, NOT from the literal
   * `default` variant: under the current save flows both the AI builder and the editor
   * write structured content to custom-named variants, while the `default` variant holds
   * the raw uploaded PDF (no structured content). So we pick the latest content-bearing
   * version, preferring the default variant if it ever carries content (future-proofing).
   *
   * Throws 404 when the resume has no structured content at all (e.g. a raw PDF upload
   * that was never built/tailored, or versions created before this field existed).
   */
  async getResumeContent(resumeId: string, userId: string) {
    const resume = await this.prisma.resume.findFirst({
      where: { id: resumeId, userId },
      include: {
        variants: {
          include: { versions: { orderBy: { versionNumber: 'desc' } } },
        },
      },
    });
    if (!resume) throw new NotFoundException('Resume not found');

    // Latest content-bearing version per variant (versions are already newest-first).
    const candidates: {
      isDefault: boolean;
      createdAt: Date;
      content: Prisma.JsonValue;
      themeId: string | null;
    }[] = [];
    for (const variant of resume.variants) {
      const version = variant.versions.find((v) => v.content != null);
      if (!version) continue;
      candidates.push({
        isDefault: variant.isDefault,
        createdAt: version.createdAt,
        content: version.content as Prisma.JsonValue,
        themeId: version.themeId,
      });
    }

    if (candidates.length === 0) {
      throw new NotFoundException('This resume has no editable content yet.');
    }

    // Prefer the default variant's content; otherwise the most recently saved across any variant.
    const chosen =
      candidates.find((c) => c.isDefault) ??
      candidates.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));

    return { content: chosen.content, themeId: chosen.themeId ?? null };
  }

  async tailorResume(resumeId: string, jd: string, userId: string) {
    const resume = await this.prisma.resume.findFirst({
      where: { id: resumeId, userId },
      include: { variants: { include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } } },
    });
    if (!resume) throw new NotFoundException('Resume not found');

    const defaultVariant = resume.variants.find((v) => v.slug === 'default');
    const latestVersion = defaultVariant?.versions?.[0];
    if (!latestVersion) throw new BadRequestException('No PDF uploaded yet. Please upload a PDF before tailoring.');

    return this.aiService.tailorResumeAgainstJd(latestVersion.fileUrl, jd);
  }

  async createVariant(resumeId: string, dto: CreateVariantDto, userId: string) {
    // 1. Verify resume ownership
    const resume = await this.prisma.resume.findFirst({
      where: { id: resumeId, userId },
      include: { variants: true },
    });
    if (!resume) throw new NotFoundException('Resume not found');

    // 2. Validate template themes
    const availableThemes = this.pdfGeneratorService.getAvailableThemes();
    const hasTheme = availableThemes.some(t => t.id === dto.themeId);
    if (!hasTheme) {
      throw new BadRequestException(`Selected theme '${dto.themeId}' does not exist.`);
    }

    // 3. Prevent duplicate slugs within the same resume
    let variant = resume.variants.find(v => v.slug === dto.slug);

    if (!variant) {
      variant = await this.prisma.variant.create({
        data: {
          resumeId,
          slug: dto.slug,
          isDefault: false,
        },
      });
    }

    // 4. Compile and generate PDF from HTML template
    const pdfBuffer = await this.pdfGeneratorService.generateResumePdf(dto.themeId, dto.tailoredData);

    // 5. Upload the compiled PDF buffer to S3 / UploadThing
    const uploadResult = await this.uploadService.uploadBufferAndCreateVersion(
      pdfBuffer,
      userId,
      resumeId,
      variant.id,
      { content: dto.tailoredData, themeId: dto.themeId },
    );

    return {
      variantId: variant.id,
      slug: variant.slug,
      fileUrl: uploadResult.fileUrl,
      versionNumber: uploadResult.versionNumber,
    };
  }

  getAvailableThemes() {
    return this.pdfGeneratorService.getAvailableThemes();
  }

  previewResume(themeId: string, tailoredData: any) {
    const html = this.pdfGeneratorService.compileHtml(themeId, tailoredData);
    return { html };
  }
}
