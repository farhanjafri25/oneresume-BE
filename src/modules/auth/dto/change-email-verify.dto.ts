import { IsEmail, IsNotEmpty, IsString, Length } from 'class-validator';

export class ChangeEmailVerifyDto {
  @IsEmail()
  newEmail: string;

  @IsString()
  @IsNotEmpty()
  @Length(6, 6)
  code: string;
}
