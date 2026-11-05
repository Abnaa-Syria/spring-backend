import {
  Body, Controller, Get, Param, ParseIntPipe, Post, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { CurrentUser, Public } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { FilesService, MAX_UPLOAD_BYTES } from './files.service.js';
import type { UploadPurpose } from './files.service.js';

class UploadDto {
  @ApiProperty({ enum: ['product-image', 'receipt', 'attachment'] })
  @IsIn(['product-image', 'receipt', 'attachment'])
  purpose: UploadPurpose;
}

@ApiTags('files')
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post()
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' }, purpose: { type: 'string', enum: ['product-image', 'receipt', 'attachment'] } },
    },
  })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  upload(@UploadedFile() file: Express.Multer.File, @Body() dto: UploadDto, @CurrentUser() user: AuthUser) {
    return this.files.save(file, dto.purpose, user);
  }

  /** Short-lived link for viewing a private file (e.g. a transfer receipt) in the browser or app. */
  @Get(':id/url')
  @ApiBearerAuth()
  url(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.files.signedUrl(id, user);
  }

  @Public()
  @Get(':id/raw')
  async raw(
    @Param('id', ParseIntPipe) id: number,
    @Query('exp') exp: string,
    @Query('sig') sig: string,
    @Res() res: Response,
  ) {
    const f = await this.files.resolveSigned(id, Number(exp), sig);
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.setHeader('Content-Disposition', 'inline');
    res.sendFile(f.path);
  }
}
