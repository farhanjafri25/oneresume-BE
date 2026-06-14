import { Injectable,
  ConflictException,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { OAuth2Client } from 'google-auth-library';
import { PrismaService } from '../../prisma/prisma.service';
import { SignupDto } from './dto/signup.dto';
import { LoginDto } from './dto/login.dto';
import { CheckEmailDto } from './dto/check-email.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { ChangeEmailRequestDto } from './dto/change-email-request.dto';
import { ChangeEmailVerifyDto } from './dto/change-email-verify.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { JwtPayload } from './auth.types';
import { UploadService } from '../upload/upload.service';
import { Resend } from 'resend';

const BCRYPT_ROUNDS = 12;

const getRandomAvatar = () => {
  const randomIndex = Math.floor(Math.random() * 12) + 1;
  return `/avatars/avatar-${randomIndex}.svg`;
};

const getOtpEmailTemplate = (otp: string) => `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f9fafb; padding: 40px 20px; color: #111827;">
  <div style="max-width: 500px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
    <div style="padding: 32px; text-align: center;">
      <h1 style="margin-top: 0; font-size: 24px; font-weight: 700; color: #111827;">Welcome to OneCV!</h1>
      <p style="font-size: 16px; color: #4b5563; line-height: 1.5; margin-bottom: 24px;">
        Thanks for signing up. Please use the verification code below to securely verify your email address.
      </p>
      <div style="background-color: #f3f4f6; padding: 16px 24px; border-radius: 6px; display: inline-block; letter-spacing: 4px; font-size: 28px; font-weight: 800; color: #4f46e5; margin-bottom: 24px;">
        ${otp}
      </div>
      <p style="font-size: 14px; color: #6b7280; margin-bottom: 0;">
        This code will expire in 15 minutes.<br/>If you didn't request this, you can safely ignore this email.
      </p>
    </div>
  </div>
</div>
`;

const getEmailChangeOtpTemplate = (otp: string) => `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f9fafb; padding: 40px 20px; color: #111827;">
  <div style="max-width: 500px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
    <div style="padding: 32px; text-align: center;">
      <h1 style="margin-top: 0; font-size: 24px; font-weight: 700; color: #111827;">Confirm your new email</h1>
      <p style="font-size: 16px; color: #4b5563; line-height: 1.5; margin-bottom: 24px;">
        Use the verification code below to confirm this as the new email address on your OneCV account.
      </p>
      <div style="background-color: #f3f4f6; padding: 16px 24px; border-radius: 6px; display: inline-block; letter-spacing: 4px; font-size: 28px; font-weight: 800; color: #4f46e5; margin-bottom: 24px;">
        ${otp}
      </div>
      <p style="font-size: 14px; color: #6b7280; margin-bottom: 0;">
        This code will expire in 15 minutes.<br/>If you didn't request this, you can safely ignore this email.
      </p>
    </div>
  </div>
</div>
`;

@Injectable()
export class AuthService {
  private readonly googleClient: OAuth2Client;
  private readonly resend: Resend;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly uploadService: UploadService,
  ) {
    this.googleClient = new OAuth2Client(this.config.get<string>('GOOGLE_CLIENT_ID'));
    const resendApiKey = this.config.get<string>('RESEND_API_KEY');
    this.resend = new Resend(resendApiKey || 'dummy_key');
  }

  // ─── Google Login ─────────────────────────────────────────────────────────────

  async googleLogin(googleToken: string) {
    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken: googleToken,
        audience: this.config.get<string>('GOOGLE_CLIENT_ID'),
      });
      
      const payload = ticket.getPayload();
      if (!payload || !payload.email) {
        throw new UnauthorizedException('Invalid Google token payload');
      }

      const { email, name } = payload;

      // Check if user already exists
      let user = await this.prisma.user.findUnique({
        where: { email },
      });

      if (!user) {
        // Auto-generate a unique username
        const baseUsername = (name || email.split('@')[0])
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '');
        
        let username = baseUsername;
        let suffix = 1;
        
        // Ensure username uniqueness
        while (await this.prisma.user.findUnique({ where: { username } })) {
          username = `${baseUsername}${suffix++}`;
        }

        // Create new user without a password
        user = await this.prisma.user.create({
          data: {
            email,
            username,
            name: name ?? null, // full display name from Google profile
            password: null, // Null is allowed now
            isVerified: true, // Google accounts are implicitly verified
            avatarUrl: getRandomAvatar(),
          },
        });
      } else if (name && name !== user.name) {
        // Keep the stored display name in sync with the Google profile on login
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: { name },
        });
      }

      return this.buildTokenResponse(user);
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException(
        error instanceof Error ? error.message : 'Google authentication failed',
      );
    }
  }

  // ─── Email existence check (email-first login UI) ─────────────────────────────

  /**
   * Reports whether an email belongs to an account that can sign in with a
   * password step. We deliberately key on `isVerified`, not mere record
   * existence, and look the email up exactly the way login()/signup() do (no
   * normalization) so the answer always matches what those endpoints will do:
   *
   *   - Verified account            → exists:true  → FE shows password step → login()
   *   - Unverified / half-signed-up → exists:false → FE shows signup step → signup()
   *                                                   re-sends OTP and renders the
   *                                                   verify step (no dead end)
   *   - No record                   → exists:false → FE shows signup step
   *
   * Google-only accounts are verified, so they map to exists:true; entering a
   * password there yields login()'s "different login method" message, and the
   * user can switch back to the email step to use Google.
   */
  async checkEmail(dto: CheckEmailDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { isVerified: true },
    });

    return { exists: Boolean(user?.isVerified) };
  }

  // ─── Signup ──────────────────────────────────────────────────────────────────

  async signup(dto: SignupDto) {
    const existingEmail = await this.prisma.user.findUnique({ where: { email: dto.email } });
    const existingUsername = await this.prisma.user.findUnique({ where: { username: dto.username } });

    if (existingUsername && existingUsername.id !== existingEmail?.id) {
      throw new ConflictException('Username already taken');
    }

    if (existingEmail) {
      if (existingEmail.isVerified) {
        throw new ConflictException('Email already in use');
      }

      // Unverified email: resend OTP and update details
      const hashedPassword = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
      const rawOtp = Math.floor(100000 + Math.random() * 900000).toString();
      const hashedOtp = await bcrypt.hash(rawOtp, BCRYPT_ROUNDS);
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

      await this.prisma.user.update({
        where: { id: existingEmail.id },
        data: {
          username: dto.username, // update username in case they changed it
          password: hashedPassword,
          otpCode: hashedOtp,
          otpExpiresAt: expiresAt,
        },
      });

      // Send email via Resend
      try {
        await this.resend.emails.send({
          from: 'OneCV <hello@no-reply.onecv.co>',
          to: existingEmail.email,
          subject: 'Verify your OneCV account',
          html: getOtpEmailTemplate(rawOtp),
        });
      } catch (error) {
        console.error('Failed to send verification email', error);
      }

      return { message: 'OTP sent to email', requiresOtp: true, email: existingEmail.email };
    }

    const hashedPassword = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    // Generate 6 digit OTP
    const rawOtp = Math.floor(100000 + Math.random() * 900000).toString();
    const hashedOtp = await bcrypt.hash(rawOtp, BCRYPT_ROUNDS);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    const user = await this.prisma.user.create({
      data: {
        username: dto.username,
        email: dto.email,
        password: hashedPassword,
        isVerified: false,
        otpCode: hashedOtp,
        otpExpiresAt: expiresAt,
        avatarUrl: getRandomAvatar(),
      },
    });

    // Send email via Resend
    try {
      await this.resend.emails.send({
        from: 'OneCV <hello@no-reply.onecv.co>', // In production, use verified domain e.g. hello@yourdomain.com
        to: user.email,
        subject: 'Verify your OneCV account',
        html: getOtpEmailTemplate(rawOtp),
      });
    } catch (error) {
      console.error('Failed to send verification email', error);
    }

    return { message: 'OTP sent to email', requiresOtp: true, email: user.email };
  }

  // ─── Login ───────────────────────────────────────────────────────────────────

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    if (!user) {
      throw new UnauthorizedException('User not found, try signing up instead');
    }

    if (!user.password) {
      throw new UnauthorizedException('Account has a different login method');
    }

    const passwordMatches = await bcrypt.compare(dto.password, user.password);
    if (!passwordMatches) {
      // Same generic message — don't reveal which field was wrong
      throw new UnauthorizedException('Invalid email or password');
    }

    if (!user.isVerified) {
      throw new UnauthorizedException('Please verify your email before logging in.');
    }

    return this.buildTokenResponse(user);
  }

  // ─── OTP Verification ───────────────────────────────────────────────────────

  async verifyOtp(dto: VerifyOtpDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user) throw new UnauthorizedException('Invalid email or code');

    if (user.isVerified) {
      return this.buildTokenResponse(user);
    }

    if (!user.otpCode || !user.otpExpiresAt) {
      throw new BadRequestException('No verification code found. Please request a new one.');
    }

    if (user.otpExpiresAt < new Date()) {
      throw new BadRequestException('Verification code has expired. Please request a new one.');
    }

    const isValid = await bcrypt.compare(dto.code, user.otpCode);
    if (!isValid) {
      throw new UnauthorizedException('Invalid verification code');
    }

    // Mark as verified and clear OTP fields
    const updatedUser = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        isVerified: true,
        otpCode: null,
        otpExpiresAt: null,
      },
    });

    return this.buildTokenResponse(updatedUser);
  }

  async resendOtp(dto: ResendOtpDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user) {
      // Return success to prevent email enumeration
      return { message: 'If the email exists, a new code was sent.' };
    }

    if (user.isVerified) {
      return { message: 'User is already verified' };
    }

    const rawOtp = Math.floor(100000 + Math.random() * 900000).toString();
    const hashedOtp = await bcrypt.hash(rawOtp, BCRYPT_ROUNDS);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        otpCode: hashedOtp,
        otpExpiresAt: expiresAt,
      },
    });

    try {
      await this.resend.emails.send({
        from: 'OneCV <hello@no-reply.onecv.co>',
        to: user.email,
        subject: 'Your new verification code',
        html: getOtpEmailTemplate(rawOtp),
      });
    } catch (error) {
      console.error('Failed to resend verification email', error);
    }

    return { message: 'OTP sent to email' };
  }

  // ─── Me (fetch own profile) ───────────────────────────────────────────────────

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        name: true,
        email: true,
        createdAt: true,
        onboardedAt: true, // ISO string or null — FE uses this as the onboarding source of truth
        password: true, // selected only to derive `hasPassword`; never returned to the client
        avatarUrl: true,
      },
    });
    if (!user) throw new UnauthorizedException('User not found');

    // Strip the hash and expose only whether a local password exists. `false`
    // means a Google-only account (no password to change, email managed by Google).
    const { password, ...rest } = user;
    return { ...rest, hasPassword: password !== null };
  }

  // ─── Mark onboarding complete ─────────────────────────────────────────────────

  /**
   * Idempotently mark the user as onboarded. Sets onboardedAt = now() only if it
   * is currently null, so re-calling never overwrites the original timestamp.
   * Returns the updated user in the same shape as getMe().
   */
  async markOnboarded(userId: string) {
    await this.prisma.user.updateMany({
      where: { id: userId, onboardedAt: null },
      data: { onboardedAt: new Date() },
    });

    return this.getMe(userId);
  }

  // ─── Update profile (username & display name) ────────────────────────────────

  /**
   * Updates the authenticated user's username and display name. Email is never
   * touched here — that goes through the OTP flow below. Username uniqueness is
   * enforced; an empty name is stored as null. Returns the updated user (getMe shape).
   */
  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const existing = await this.prisma.user.findUnique({
      where: { username: dto.username },
      select: { id: true },
    });
    if (existing && existing.id !== userId) {
      throw new ConflictException('Username already taken');
    }

    const data: { username: string; name?: string | null } = {
      username: dto.username,
    };

    if (Object.prototype.hasOwnProperty.call(dto, 'name')) {
      data.name = dto.name?.trim() ? dto.name.trim() : null;
    }

    await this.prisma.user.update({
      where: { id: userId },
      data,
    });

    return this.getMe(userId);
  }

  // ─── Change email (OTP flow) ─────────────────────────────────────────────────

  /**
   * Starts an email change: validates the new address, emails an OTP to it, and
   * stashes the pending email + hashed OTP. The live email is NOT changed yet.
   */
  async changeEmailRequest(userId: string, dto: ChangeEmailRequestDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');

    // Google-only accounts: login keys on email and there is no password, so
    // decoupling the email would lock the user out. Email is immutable for them.
    if (!user.password) {
      throw new BadRequestException('Email is managed by Google');
    }

    if (dto.newEmail === user.email) {
      throw new BadRequestException('This is already your email');
    }

    const taken = await this.prisma.user.findUnique({
      where: { email: dto.newEmail },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException('Email already in use');
    }

    const rawOtp = Math.floor(100000 + Math.random() * 900000).toString();
    const hashedOtp = await bcrypt.hash(rawOtp, BCRYPT_ROUNDS);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        pendingEmail: dto.newEmail,
        pendingEmailOtp: hashedOtp,
        pendingEmailOtpExpiresAt: expiresAt,
      },
    });

    try {
      await this.resend.emails.send({
        from: 'OneCV <hello@no-reply.onecv.co>',
        to: dto.newEmail,
        subject: 'Confirm your new OneCV email',
        html: getEmailChangeOtpTemplate(rawOtp),
      });
    } catch (error) {
      console.error('Failed to send email-change verification email', error);
    }

    return { requiresOtp: true };
  }

  /**
   * Confirms an email change: validates the OTP against the stored pending email,
   * then swaps the live email and clears the pending fields. Returns getMe shape.
   */
  async changeEmailVerify(userId: string, dto: ChangeEmailVerifyDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');

    if (
      !user.pendingEmail ||
      !user.pendingEmailOtp ||
      !user.pendingEmailOtpExpiresAt ||
      user.pendingEmail !== dto.newEmail
    ) {
      throw new BadRequestException('No pending email change for this address');
    }

    if (user.pendingEmailOtpExpiresAt < new Date()) {
      throw new BadRequestException('Verification code has expired. Please try again.');
    }

    const isValid = await bcrypt.compare(dto.code, user.pendingEmailOtp);
    if (!isValid) {
      throw new BadRequestException('Invalid verification code');
    }

    // Guard against the address being claimed between request and verify.
    const taken = await this.prisma.user.findUnique({
      where: { email: dto.newEmail },
      select: { id: true },
    });
    if (taken && taken.id !== userId) {
      throw new ConflictException('Email already in use');
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        email: dto.newEmail,
        pendingEmail: null,
        pendingEmailOtp: null,
        pendingEmailOtpExpiresAt: null,
      },
    });

    return this.getMe(userId);
  }

  // ─── Change password ─────────────────────────────────────────────────────────

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');

    if (!user.password) {
      throw new BadRequestException(
        'Your account has no password. It is managed by Google.',
      );
    }

    const matches = await bcrypt.compare(dto.currentPassword, user.password);
    if (!matches) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const hashedPassword = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });

    return { success: true };
  }

  // ─── Delete account ──────────────────────────────────────────────────────────

  /**
   * Hard-deletes the user and all owned data. Resumes → variants → versions →
   * view logs cascade via the DB; uploaded files are removed from storage first
   * (collected before the row disappears). Idempotent: a missing user resolves OK.
   */
  async deleteAccount(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        resumes: { include: { variants: { include: { versions: true } } } },
      },
    });

    // Already gone — treat as success so a retried call is a no-op.
    if (!user) return { success: true };

    const fileKeys = user.resumes.flatMap((resume) =>
      resume.variants.flatMap((variant) =>
        variant.versions.map((version) => version.publicId),
      ),
    );

    if (fileKeys.length > 0) {
      // Best-effort: deleteFiles swallows its own errors so a storage hiccup
      // never blocks the account deletion.
      await this.uploadService.deleteFiles(fileKeys);
    }

    // Cascades to resumes, variants, versions and view logs (onDelete: Cascade).
    await this.prisma.user.delete({ where: { id: userId } });

    return { success: true };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  private buildTokenResponse(user: {
    id: string;
    username: string;
    name?: string | null;
    email: string;
    onboardedAt?: Date | null;
    avatarUrl?: string | null;
  }) {
    const payload: JwtPayload = {
      sub: user.id,
      username: user.username,
      email: user.email,
    };

    const accessToken = this.jwt.sign(payload);

    return {
      accessToken,
      user: {
        id: user.id,
        username: user.username,
        name: user.name ?? null,
        email: user.email,
        onboardedAt: user.onboardedAt ?? null,
        avatarUrl: user.avatarUrl ?? null,
      },
    };
  }
}
