import { IsUUID } from 'class-validator';

export class RevertVersionDto {
  // The version to revert to. A new version reusing this version's file is appended.
  @IsUUID()
  versionId: string;
}
