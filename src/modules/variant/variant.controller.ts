import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { VariantService } from './variant.service';
import { CreateVariantDto } from './dto/create-variant.dto';
import { RevertVersionDto } from './dto/revert-version.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/auth.types';

@Controller('resumes/:resumeId/variants')
export class VariantController {
  constructor(private readonly variantService: VariantService) {}

  @Post()
  create(
    @Param('resumeId') resumeId: string,
    @Body() dto: CreateVariantDto,
  ) {
    dto.resumeId = resumeId; // override from URL
    return this.variantService.create(dto);
  }

  @Get()
  findAll(@Param('resumeId') resumeId: string) {
    return this.variantService.findByResumeId(resumeId);
  }

  @Get(':variantId')
  findOne(@Param('variantId') variantId: string) {
    return this.variantService.findById(variantId);
  }

  // POST /api/resumes/:resumeId/variants/:variantId/revert
  // Appends a new version reusing the target version's file (non-destructive).
  @Post(':variantId/revert')
  revert(
    @Param('resumeId') resumeId: string,
    @Param('variantId') variantId: string,
    @Body() dto: RevertVersionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.variantService.revertToVersion(
      resumeId,
      variantId,
      dto.versionId,
      user.id,
    );
  }
}
