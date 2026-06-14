import { IsOptional, IsString, Matches, MinLength } from 'class-validator';

export class UpdateProfileDto {
  @IsString()
  @MinLength(3)
  @Matches(/^[a-z0-9_-]+$/, {
    message:
      'Username can only contain lowercase letters, numbers, hyphens and underscores',
  })
  username: string;

  // Display name is optional and may be an empty string (cleared by the user).
  @IsOptional()
  @IsString()
  name?: string;
}
