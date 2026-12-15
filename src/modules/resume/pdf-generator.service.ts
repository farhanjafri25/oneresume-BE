import { Injectable, BadRequestException, InternalServerErrorException } from '@nestjs/common';
import * as handlebars from 'handlebars';
import * as puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
import * as fs from 'fs';
import * as path from 'path';

/**
 * True when running on a serverless platform (Vercel / AWS Lambda) where
 * Chromium must come from @sparticuz/chromium instead of a local install.
 */
const IS_SERVERLESS = !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;

/** Common local Chrome locations, used only when not running serverless. */
const LOCAL_CHROME_CANDIDATES = [
  process.env.PUPPETEER_EXECUTABLE_PATH,
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean) as string[];

/**
 * Resolves a file inside src/constants. Vercel runs the function from the
 * project root (process.cwd() === /var/task), and locally the compiled file
 * lives under dist/, so we try both locations.
 */
function resolveConstantPath(fileName: string): string {
  const candidates = [
    path.join(process.cwd(), 'src', 'constants', fileName),
    path.join(__dirname, '..', '..', '..', '..', 'src', 'constants', fileName),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

@Injectable()
export class PdfGeneratorService {
  private readonly htmlTemplatePath: string;
  private readonly themesCssPath: string;

  constructor() {
    this.htmlTemplatePath = resolveConstantPath('resume.html');
    this.themesCssPath = resolveConstantPath('themes.css');
  }

  compileHtml(themeId: string, tailoredData: any): string {
    if (!fs.existsSync(this.htmlTemplatePath)) {
      throw new InternalServerErrorException(`HTML Template file not found at: ${this.htmlTemplatePath}`);
    }
    if (!fs.existsSync(this.themesCssPath)) {
      throw new InternalServerErrorException(`Themes CSS file not found at: ${this.themesCssPath}`);
    }

    const htmlTemplate = fs.readFileSync(this.htmlTemplatePath, 'utf8');
    const themesCss = fs.readFileSync(this.themesCssPath, 'utf8');

    const themeStyles = this.extractThemeStyles(themesCss, themeId);
    const templateWithStyles = htmlTemplate.replace('{{theme_styles}}', themeStyles);

    const compiledTemplate = handlebars.compile(templateWithStyles);
    return compiledTemplate(tailoredData);
  }

  /**
   * Launches Chromium and returns a browser instance.
   * - Vercel/Lambda: uses the bundled serverless Chromium (@sparticuz/chromium).
   * - Local dev: uses a locally installed Chrome (set PUPPETEER_EXECUTABLE_PATH or CHROME_PATH to override).
   */
  private async launchBrowser(): Promise<puppeteer.Browser> {
    if (IS_SERVERLESS) {
      return puppeteer.launch({
        args: chromium.args,
        executablePath: await chromium.executablePath(),
        headless: 'shell',
      });
    }

    const executablePath = LOCAL_CHROME_CANDIDATES.find((p) => fs.existsSync(p));
    if (!executablePath) {
      throw new InternalServerErrorException(
        'No local Chrome found. Install Google Chrome or set PUPPETEER_EXECUTABLE_PATH.',
      );
    }
    return puppeteer.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
  }

  /**
   * Compiles the HTML template and selected CSS theme with Handlebars,
   * then launches headless Chromium to print the page to a PDF Buffer.
   */
  async generateResumePdf(themeId: string, tailoredData: any): Promise<Buffer> {
    const compiledHtml = this.compileHtml(themeId, tailoredData);

    let browser: puppeteer.Browser;
    try {
      browser = await this.launchBrowser();
    } catch (launchError: any) {
      if (launchError instanceof InternalServerErrorException) throw launchError;
      throw new InternalServerErrorException(`Puppeteer failed to launch: ${launchError?.message || launchError}`);
    }

    try {
      const page = await browser.newPage();
      await page.setContent(compiledHtml, { waitUntil: 'load' });

      const pdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: {
          top: '15mm',
          bottom: '15mm',
          left: '15mm',
          right: '15mm',
        },
      });

      return Buffer.from(pdfBuffer);
    } catch (renderError: any) {
      throw new InternalServerErrorException(`Puppeteer PDF rendering failed: ${renderError?.message || renderError}`);
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  /**
   * Helper that extracts the CSS styling blocks matching the selected themeId (e.g. "theme-1").
   */
  private extractThemeStyles(cssContent: string, themeId: string): string {
    const numericIdStr = themeId.replace(/[^0-9]/g, '');
    const targetIndex = parseInt(numericIdStr, 10);

    if (isNaN(targetIndex) || targetIndex < 1) {
      throw new BadRequestException(`Invalid theme identifier: ${themeId}. Use values like theme-1 to theme-6.`);
    }

    // Split stylesheet content by headers
    const delimiter = /\/\*\s*-+\r?\n\s*THEME\s+\d+:/i;
    const blocks = cssContent.split(delimiter);

    // blocks[0] contains file header, blocks[1..N] contains theme details
    if (targetIndex >= blocks.length) {
      throw new BadRequestException(`Selected theme '${themeId}' does not exist. Available themes: 1 to ${blocks.length - 1}.`);
    }

    // The theme code is in blocks[targetIndex]. We need to strip off the remaining comments block
    const themeBlock = blocks[targetIndex];
    const endOfCommentIndex = themeBlock.indexOf('*/');
    if (endOfCommentIndex === -1) {
      return themeBlock;
    }
    return themeBlock.substring(endOfCommentIndex + 2).trim();
  }

  /**
   * Helper to retrieve list of themes metadata parsed directly from themes.css
   */
  getAvailableThemes(): Array<{ id: string; name: string; description: string; vibe: string }> {
    if (!fs.existsSync(this.themesCssPath)) {
      return [];
    }

    const cssContent = fs.readFileSync(this.themesCssPath, 'utf8');
    const delimiter = /\/\*\s*-+\r?\n\s*THEME\s+(\d+):/i;
    const parts = cssContent.split(delimiter);
    const themesList = [];

    for (let i = 1; i < parts.length; i += 2) {
      const themeNum = parts[i];
      const themeBlock = parts[i + 1] || '';

      const endOfCommentIndex = themeBlock.indexOf('*/');
      const commentText = endOfCommentIndex !== -1 ? themeBlock.substring(0, endOfCommentIndex) : '';

      // Parse metadata lines
      const lines = commentText.split('\n');
      const name = lines[0] ? lines[0].replace(/^-+/, '').trim() : `Theme ${themeNum}`;

      let description = '';
      let vibe = '';

      lines.forEach((line) => {
        const lowerLine = line.toLowerCase();
        if (lowerLine.includes('best for:')) {
          description = line.substring(line.indexOf(':') + 1).trim();
        } else if (lowerLine.includes('vibe:')) {
          vibe = line.substring(line.indexOf(':') + 1).trim();
        }
      });

      themesList.push({
        id: `theme-${themeNum}`,
        name,
        description,
        vibe,
      });
    }

    return themesList;
  }
}
