import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { SignupDto } from './dto/signup.dto';
import { LoginDto } from './dto/login.dto';
import { CheckEmailDto } from './dto/check-email.dto';
import { GoogleLoginDto } from './dto/google-login.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { ChangeEmailRequestDto } from './dto/change-email-request.dto';
import { ChangeEmailVerifyDto } from './dto/change-email-verify.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { Public } from './decorators/public.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { AuthenticatedUser } from './auth.types';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /**
   * POST /api/auth/signup
   * Public — no token required
   * Returns: { accessToken, user }
   */
  @Public()
  @Post('signup')
  signup(@Body() dto: SignupDto) {
    return this.authService.signup(dto);
  }

  /**
   * POST /api/auth/check-email
   * Public — no token required
   * Powers the email-first login UI: decides whether to show the password
   * (sign-in) step or the signup step for a given email.
   * Returns: { exists: boolean } — true only for a verified account, so that
   * unverified / half-signed-up emails are routed back through signup (which
   * resends their OTP) instead of a password step that can't complete.
   */
  @Public()
  @Post('check-email')
  @HttpCode(HttpStatus.OK)
  checkEmail(@Body() dto: CheckEmailDto) {
    return this.authService.checkEmail(dto);
  }

  /**
   * POST /api/auth/login
   * Public — no token required
   * Returns: { accessToken, user }
   */
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK) // default is 201, override to 200 for login
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  /**
   * POST /api/auth/google
   * Public — no token required
   * Returns: { accessToken, user }
   */
  @Public()
  @Post('google')
  @HttpCode(HttpStatus.OK)
  googleLogin(@Body() dto: GoogleLoginDto) {
    return this.authService.googleLogin(dto.googleToken);
  }

  /**
   * POST /api/auth/verify-otp
   * Public — no token required
   * Returns: { accessToken, user }
   */
  @Public()
  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.authService.verifyOtp(dto);
  }

  /**
   * POST /api/auth/resend-otp
   * Public — no token required
   */
  @Public()
  @Post('resend-otp')
  @HttpCode(HttpStatus.OK)
  resendOtp(@Body() dto: ResendOtpDto) {
    return this.authService.resendOtp(dto);
  }


  /**
   * GET /api/auth/me
   * Protected — requires valid Bearer token
   * Returns the authenticated user's profile (no password)
   */
  @Get('me')
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getMe(user.id);
  }

  /**
   * POST /api/auth/onboarded
   * Protected — requires valid Bearer token
   * Idempotently marks onboarding complete (sets onboardedAt = now() only if null)
   * and returns the updated user (same shape as GET /auth/me).
   */
  @Post('onboarded')
  @HttpCode(HttpStatus.OK)
  markOnboarded(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.markOnboarded(user.id);
  }

  /**
   * PATCH /api/auth/profile
   * Protected — updates username & display name (not email).
   * Returns the updated user (same shape as GET /auth/me). 409 on username clash.
   */
  @Patch('profile')
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.authService.updateProfile(user.id, dto);
  }

  /**
   * POST /api/auth/email/change-request
   * Protected — starts an email change by emailing an OTP to the new address.
   * Does not change the stored email. Returns { requiresOtp: true }.
   */
  @Post('email/change-request')
  @HttpCode(HttpStatus.OK)
  changeEmailRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangeEmailRequestDto,
  ) {
    return this.authService.changeEmailRequest(user.id, dto);
  }

  /**
   * POST /api/auth/email/change-verify
   * Protected — confirms the email change with the OTP sent to the new address.
   * Returns the updated user (same shape as GET /auth/me).
   */
  @Post('email/change-verify')
  @HttpCode(HttpStatus.OK)
  changeEmailVerify(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangeEmailVerifyDto,
  ) {
    return this.authService.changeEmailVerify(user.id, dto);
  }

  /**
   * POST /api/auth/password/change
   * Protected — verifies the current password and sets a new one.
   * Returns { success: true }.
   */
  @Post('password/change')
  @HttpCode(HttpStatus.OK)
  changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.authService.changePassword(user.id, dto);
  }

  /**
   * DELETE /api/auth/account
   * Protected — hard-deletes the user and all owned data. Idempotent.
   * Returns { success: true }.
   */
  @Delete('account')
  @HttpCode(HttpStatus.OK)
  deleteAccount(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.deleteAccount(user.id);
  }
}
