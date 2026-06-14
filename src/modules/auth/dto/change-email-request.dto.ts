import { IsEmail } from 'class-validator';

export class ChangeEmailRequestDto {
  @IsEmail()
  newEmail: string;
}
