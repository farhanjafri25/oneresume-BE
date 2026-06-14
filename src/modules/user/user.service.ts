import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateProfileDto } from './dto/update-profile.dto';

@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Public profile lookup — password is never selected.
   */
  async findByUsername(username: string) {
    const user = await this.prisma.user.findUnique({
      where: { username },
      select: { id: true, username: true, email: true, createdAt: true, avatarUrl: true },
    });
    if (!user) throw new NotFoundException(`User "${username}" not found`);
    return user;
  }

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, username: true, email: true, createdAt: true, avatarUrl: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  /**
   * Returns all resumes (with variants + latest version) for the authenticated user.
   */
  async findResumesByUserId(userId: string) {
    return this.prisma.resume.findMany({
      where: { userId },
      include: {
        variants: {
          include: {
            versions: {
              orderBy: { versionNumber: 'desc' },
              take: 1,
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) throw new NotFoundException('User not found');

    return this.prisma.user.update({
      where: { id: userId },
      data: {
        avatarUrl: dto.avatarUrl,
      },
      select: {
        id: true,
        username: true,
        name: true,
        email: true,
        createdAt: true,
        onboardedAt: true,
        avatarUrl: true,
      },
    });
  }
}
