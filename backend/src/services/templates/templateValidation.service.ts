import { ITemplateComponent, TemplateCategory } from '../../models/Template';

export interface TemplateValidationPayload {
  name?: string;
  language?: string;
  category?: string;
  components?: ITemplateComponent[];
  wabaId?: string;
}

export interface TemplateValidationResult {
  valid: boolean;
  errors: string[];
  variableCount: number;
  components?: ITemplateComponent[];
}

// Standard ISO 639-1 / Meta supported language code pattern
// Examples: en, en_US, en_GB, es, es_ES, pt_BR, fr, de, it, hi, ar, zh_CN
const META_LANGUAGE_CODE_REGEX = /^[a-z]{2}(?:_[A-Z]{2})?$/;

// Meta template name rule: lowercase alphanumeric and underscores only, 1-512 characters
const META_TEMPLATE_NAME_REGEX = /^[a-z0-9_]{1,512}$/;

/**
 * ============================================================================
 * WHATSAPP TEMPLATE VALIDATION SERVICE
 * ============================================================================
 * Strictly validates message templates against Meta WhatsApp Business Platform
 * specifications prior to local persistence or remote API submission.
 * ============================================================================
 */
export class TemplateValidationService {
  /**
   * Validates a complete template payload.
   */
  public validateTemplatePayload(payload: TemplateValidationPayload): TemplateValidationResult {
    const errors: string[] = [];

    // 1. Template Name Validation
    if (!payload.name || typeof payload.name !== 'string') {
      errors.push('Template name is required and must be a string.');
    } else {
      const name = payload.name.trim();
      if (name.length === 0) {
        errors.push('Template name cannot be empty.');
      } else if (name.length > 512) {
        errors.push('Template name exceeds maximum length of 512 characters.');
      } else if (!META_TEMPLATE_NAME_REGEX.test(name)) {
        errors.push(
          'Template name can only contain lowercase alphanumeric characters and underscores (e.g. "order_confirmation_v1"). Spaces, uppercase characters, and special symbols are not allowed.'
        );
      }
    }

    // 2. Category Validation
    const validCategories: TemplateCategory[] = ['MARKETING', 'UTILITY', 'AUTHENTICATION'];
    if (!payload.category || typeof payload.category !== 'string') {
      errors.push('Template category is required (MARKETING, UTILITY, AUTHENTICATION).');
    } else {
      const category = payload.category.trim().toUpperCase() as TemplateCategory;
      if (!validCategories.includes(category)) {
        errors.push(`Invalid category "${payload.category}". Must be one of: ${validCategories.join(', ')}.`);
      }
    }

    // 3. Language Validation
    if (!payload.language || typeof payload.language !== 'string') {
      errors.push('Template language code is required (e.g. "en_US", "es_ES").');
    } else {
      const lang = payload.language.trim();
      if (!META_LANGUAGE_CODE_REGEX.test(lang)) {
        errors.push(
          `Invalid language code format "${payload.language}". Must follow Meta format such as "en", "en_US", "es", "pt_BR".`
        );
      }
    }

    // 4. Components Validation
    const components = payload.components;
    if (!Array.isArray(components) || components.length === 0) {
      errors.push('Template must contain components, including a mandatory BODY component.');
      return { valid: false, errors, variableCount: 0 };
    }

    let bodyCount = 0;
    let headerCount = 0;
    let footerCount = 0;
    let buttonsCount = 0;
    let carouselCount = 0;
    let totalVariables = 0;

    for (let i = 0; i < components.length; i++) {
      const comp = components[i];
      if (!comp || typeof comp !== 'object') {
        errors.push(`Component at index ${i} is invalid.`);
        continue;
      }

      const type = (comp.type || '').toUpperCase();

      if (type === 'BODY') {
        bodyCount++;
        const bodyRes = this.validateBodyComponent(comp, i, payload.category);
        errors.push(...bodyRes.errors);
        totalVariables += bodyRes.variableCount;
      } else if (type === 'HEADER') {
        headerCount++;
        const headerRes = this.validateHeaderComponent(comp, i, payload.category);
        errors.push(...headerRes.errors);
        totalVariables += headerRes.variableCount;
      } else if (type === 'FOOTER') {
        footerCount++;
        const footerRes = this.validateFooterComponent(comp, i, payload.category);
        errors.push(...footerRes.errors);
      } else if (type === 'BUTTONS') {
        buttonsCount++;
        const buttonsRes = this.validateButtonsComponent(comp, i, payload.category);
        errors.push(...buttonsRes.errors);
      } else if (type === 'CAROUSEL') {
        carouselCount++;
        const carouselRes = this.validateCarouselComponent(comp, i, payload.category);
        errors.push(...carouselRes.errors);
      } else {
        errors.push(`Unsupported component type "${comp.type}". Supported types: HEADER, BODY, FOOTER, BUTTONS, CAROUSEL.`);
      }
    }

    if (bodyCount === 0) {
      errors.push('A BODY component is strictly required for every WhatsApp template.');
    } else if (bodyCount > 1) {
      errors.push('Template cannot contain more than one BODY component.');
    }

    if (headerCount > 1) {
      errors.push('Template cannot contain more than one HEADER component.');
    }

    if (footerCount > 1) {
      errors.push('Template cannot contain more than one FOOTER component.');
    }

    if (buttonsCount > 1) {
      errors.push('Template cannot contain more than one BUTTONS component.');
    }

    if (carouselCount > 1) {
      errors.push('Template cannot contain more than one CAROUSEL component.');
    }

    if (carouselCount > 0) {
      if (headerCount > 0) {
        errors.push('Carousel templates cannot contain a top-level HEADER component. Headers must be defined within individual carousel cards.');
      }
      if (footerCount > 0) {
        errors.push('Carousel templates cannot contain a top-level FOOTER component.');
      }
      if (buttonsCount > 0) {
        errors.push('Carousel templates cannot contain top-level BUTTONS. Buttons must be defined within individual carousel cards.');
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      variableCount: totalVariables,
      components,
    };
  }

  /**
   * Validates BODY component text, variable sequential numbering, and examples.
   */
  private validateBodyComponent(
    comp: ITemplateComponent,
    idx: number,
    category?: string
  ): { errors: string[]; variableCount: number } {
    const errors: string[] = [];
    let variableCount = 0;

    if (!comp.text || typeof comp.text !== 'string' || comp.text.trim() === '') {
      errors.push(`BODY component (index ${idx}) text content cannot be empty.`);
      return { errors, variableCount: 0 };
    }

    if (comp.text.length > 1024) {
      errors.push(`BODY component text exceeds maximum length of 1024 characters (current: ${comp.text.length}).`);
    }

    // Extract variables {{1}}, {{2}}...
    const matches = comp.text.match(/\{\{(\d+)\}\}/g) || [];
    const varIndices: number[] = [];

    for (const m of matches) {
      const num = parseInt(m.replace(/\D/g, ''), 10);
      varIndices.push(num);
    }

    if (category && category.toUpperCase() === 'AUTHENTICATION') {
      if (!varIndices.includes(1)) {
        errors.push('Category AUTHENTICATION requires {{1}} as the one-time verification passcode placeholder in the BODY.');
      }
    }

    if (varIndices.length > 0) {
      // Must start at 1 and be sequentially ordered without gaps
      const uniqueIndices = Array.from(new Set(varIndices)).sort((a, b) => a - b);
      variableCount = uniqueIndices.length;

      if (uniqueIndices[0] !== 1) {
        errors.push(
          `BODY variables must start at {{1}}. Found variable {{${uniqueIndices[0]}}} as the lowest index.`
        );
      }

      for (let k = 0; k < uniqueIndices.length; k++) {
        const expected = k + 1;
        if (uniqueIndices[k] !== expected) {
          errors.push(
            `BODY variables must be sequential without gaps. Expected {{${expected}}}, but found {{${uniqueIndices[k]}}}.`
          );
        }
      }

      // Check for malformed variables like {{name}} or empty brackets {{}}
      const invalidVarMatches = comp.text.match(/\{\{([^0-9\}]+|\s*)\}\}/g);
      if (invalidVarMatches) {
        errors.push(
          `Invalid variable format in BODY: "${invalidVarMatches.join(', ')}". Meta variables must be numeric like {{1}}, {{2}}.`
        );
      }

      // Verify example values when variables exist in BODY
      const example = comp.example as any;
      if (!example || !example.body_text) {
        errors.push(
          `Meta requires sample values ("example.body_text") for templates containing BODY variables (${variableCount} variable(s) found).`
        );
      } else if (!Array.isArray(example.body_text) || example.body_text.length === 0) {
        errors.push(
          'example.body_text must be a 2D array of sample string values (e.g. [["John", "10492"]]).'
        );
      } else {
        const sampleRow = example.body_text[0];
        if (!Array.isArray(sampleRow)) {
          errors.push('example.body_text[0] must be an array of sample strings matching the number of variables.');
        } else if (sampleRow.length !== variableCount) {
          errors.push(
            `example.body_text sample count (${sampleRow.length}) does not match the number of variables in BODY (${variableCount}).`
          );
        } else {
          for (let s = 0; s < sampleRow.length; s++) {
            if (typeof sampleRow[s] !== 'string' || sampleRow[s].trim() === '') {
              errors.push(`Sample value at index ${s} in example.body_text cannot be empty.`);
            }
          }
        }
      }
    }

    return { errors, variableCount };
  }

  /**
   * Validates HEADER component format, text length, variables, and media examples.
   */
  private validateHeaderComponent(
    comp: ITemplateComponent,
    idx: number,
    category?: string
  ): { errors: string[]; variableCount: number } {
    const errors: string[] = [];
    let variableCount = 0;

    const validFormats = ['TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT', 'LOCATION'];
    const format = (comp.format || 'TEXT').toUpperCase();

    if (!validFormats.includes(format)) {
      errors.push(`Invalid HEADER format "${comp.format}". Supported formats: ${validFormats.join(', ')}.`);
      return { errors, variableCount: 0 };
    }

    if (category && category.toUpperCase() === 'AUTHENTICATION') {
      errors.push('Category AUTHENTICATION does not permit HEADER components according to Meta specifications.');
      return { errors, variableCount: 0 };
    }

    if (format === 'TEXT') {
      if (!comp.text || typeof comp.text !== 'string' || comp.text.trim() === '') {
        errors.push(`HEADER component (index ${idx}) text cannot be empty for format TEXT.`);
        return { errors, variableCount: 0 };
      }

      if (comp.text.length > 60) {
        errors.push(`HEADER text exceeds maximum length of 60 characters (current: ${comp.text.length}).`);
      }

      const matches = comp.text.match(/\{\{(\d+)\}\}/g) || [];
      if (matches.length > 1) {
        errors.push('HEADER component supports at most 1 variable ({{1}}).');
      } else if (matches.length === 1) {
        variableCount = 1;
        const num = parseInt(matches[0].replace(/\D/g, ''), 10);
        if (num !== 1) {
          errors.push(`HEADER variable must be {{1}}. Found {{${num}}}.`);
        }

        const example = comp.example as any;
        if (!example || !Array.isArray(example.header_text) || example.header_text.length === 0) {
          errors.push('example.header_text is required for templates containing a variable in the HEADER.');
        } else if (typeof example.header_text[0] !== 'string' || example.header_text[0].trim() === '') {
          errors.push('example.header_text[0] must be a non-empty sample string.');
        }
      }
    } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(format)) {
      if (comp.text && comp.text.trim() !== '') {
        errors.push(`HEADER component with format ${format} cannot contain text.`);
      }

      // Media example handle validation
      const example = comp.example as any;
      if (example && example.header_handle) {
        if (!Array.isArray(example.header_handle) || example.header_handle.length === 0) {
          errors.push(`example.header_handle must be an array with at least one sample media URL or handle.`);
        }
      }
    } else if (format === 'LOCATION') {
      if (comp.text && comp.text.trim() !== '') {
        errors.push('HEADER component with format LOCATION cannot contain text.');
      }
    }

    return { errors, variableCount };
  }

  /**
   * Validates FOOTER component text and ensures no variables are included.
   */
  private validateFooterComponent(
    comp: ITemplateComponent,
    idx: number,
    category?: string
  ): { errors: string[] } {
    const errors: string[] = [];

    if (category && category.toUpperCase() === 'AUTHENTICATION') {
      errors.push('Category AUTHENTICATION does not permit custom FOOTER components according to Meta specifications.');
      return { errors };
    }

    if (!comp.text || typeof comp.text !== 'string' || comp.text.trim() === '') {
      errors.push(`FOOTER component (index ${idx}) text cannot be empty.`);
      return { errors };
    }

    if (comp.text.length > 60) {
      errors.push(`FOOTER text exceeds maximum length of 60 characters (current: ${comp.text.length}).`);
    }

    // Invariant: FOOTER cannot contain variables
    if (/\{\{\d+\}\}/.test(comp.text)) {
      errors.push('Variables are not permitted in FOOTER components according to Meta specifications.');
    }

    return { errors };
  }

  /**
   * Validates BUTTONS component list, button types, counts, and length constraints.
   */
  private validateButtonsComponent(
    comp: ITemplateComponent,
    idx: number,
    category?: string
  ): { errors: string[] } {
    const errors: string[] = [];

    const buttons = comp.buttons as any[];
    if (!Array.isArray(buttons) || buttons.length === 0) {
      errors.push(`BUTTONS component (index ${idx}) must contain at least one button.`);
      return { errors };
    }

    if (buttons.length > 10) {
      errors.push(`BUTTONS component exceeds maximum limit of 10 buttons (found ${buttons.length}).`);
    }

    if (category && category.toUpperCase() === 'AUTHENTICATION') {
      for (let b = 0; b < buttons.length; b++) {
        const btn = buttons[b];
        const btnType = (btn?.type || '').toUpperCase();
        if (!['OTP', 'COPY_CODE'].includes(btnType)) {
          errors.push(
            `Category AUTHENTICATION only permits OTP or COPY_CODE buttons (found: "${btn?.type}").`
          );
        }
      }
    }

    let quickReplyCount = 0;
    const validButtonTypes = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'OTP', 'COPY_CODE'];

    for (let b = 0; b < buttons.length; b++) {
      const btn = buttons[b];
      if (!btn || typeof btn !== 'object') {
        errors.push(`Button at index ${b} is invalid.`);
        continue;
      }

      const btnType = (btn.type || '').toUpperCase();
      if (!validButtonTypes.includes(btnType)) {
        errors.push(
          `Button at index ${b} has invalid type "${btn.type}". Supported types: ${validButtonTypes.join(', ')}.`
        );
        continue;
      }

      if (!btn.text || typeof btn.text !== 'string' || btn.text.trim() === '') {
        errors.push(`Button at index ${b} must have non-empty text.`);
      } else if (btn.text.length > 25) {
        errors.push(`Button text at index ${b} exceeds maximum 25 characters (current: ${btn.text.length}).`);
      }

      if (btnType === 'QUICK_REPLY') {
        quickReplyCount++;
      } else if (btnType === 'URL') {
        if (!btn.url || typeof btn.url !== 'string' || btn.url.trim() === '') {
          errors.push(`URL button at index ${b} requires a valid "url" field.`);
        } else if (btn.url.length > 2000) {
          errors.push(`Button URL at index ${b} exceeds 2000 characters.`);
        } else {
          const varMatches = btn.url.match(/\{\{(\d+)\}\}/g) || [];
          if (varMatches.length > 1) {
            errors.push(`URL button at index ${b} can contain at most one variable.`);
          } else if (varMatches.length === 1 && (!btn.example || !Array.isArray(btn.example))) {
            errors.push(`URL button at index ${b} with variable must provide sample "example" URL array.`);
          }
        }
      } else if (btnType === 'PHONE_NUMBER') {
        const rawPhone = (btn.phone_number !== undefined && btn.phone_number !== null
          ? btn.phone_number
          : btn.phoneNumber !== undefined && btn.phoneNumber !== null
          ? btn.phoneNumber
          : '').toString().trim();

        if (!rawPhone) {
          errors.push(
            `PHONE_NUMBER button at index ${b} requires a phone number. Enter the full phone number with country code, such as +919876543210.`
          );
        } else if (!rawPhone.startsWith('+')) {
          const suggested = rawPhone.replace(/^0+/, '');
          errors.push(
            `Phone number "${rawPhone}" for button at index ${b} is missing an international country calling code. Enter the full phone number with country code starting with '+', such as +91${suggested || '9876543210'} or +15551234567.`
          );
        } else {
          // Normalize safe separators (spaces, hyphens, parentheses, dots)
          const normalized = '+' + rawPhone.slice(1).replace(/[\s\-\(\)\.]/g, '');
          if (!/^\+[0-9]+$/.test(normalized)) {
            errors.push(
              `Phone number "${rawPhone}" for button at index ${b} contains invalid characters. Phone numbers must contain only digits with a leading '+' country code.`
            );
          } else {
            const digits = normalized.slice(1);
            if (digits.startsWith('0')) {
              errors.push(
                `Phone number "${rawPhone}" for button at index ${b} has an invalid country code starting with 0. Country calling codes must begin with 1-9.`
              );
            } else if (digits.length < 7 || digits.length > 15) {
              errors.push(
                `Phone number "${rawPhone}" for button at index ${b} has an invalid length (${digits.length} digits). Full international phone numbers must be between 7 and 15 digits including country code (e.g. +919876543210).`
              );
            } else {
              // Canonicalize property name and normalized value on the component button
              btn.phone_number = normalized;
              if ('phoneNumber' in btn) {
                delete btn.phoneNumber;
              }
            }
          }
        }
      } else if (btnType === 'OTP') {
        if (!btn.otp_type || !['COPY_CODE', 'ONE_TAP'].includes(btn.otp_type)) {
          errors.push(`OTP button at index ${b} requires otp_type: "COPY_CODE" or "ONE_TAP".`);
        }
      } else if (btnType === 'COPY_CODE') {
        const couponCode = (btn.example || btn.coupon_code || btn.code || '').toString().trim();
        if (couponCode && couponCode.length > 25) {
          errors.push(`COPY_CODE button at index ${b} code value exceeds maximum 25 characters.`);
        }
      }
    }

    if (quickReplyCount > 3 && buttons.length !== quickReplyCount) {
      errors.push('Cannot mix more than 3 QUICK_REPLY buttons with other button types.');
    }

    return { errors };
  }

  /**
   * Validates CAROUSEL component cards, media, and button structures.
   */
  private validateCarouselComponent(
    comp: ITemplateComponent,
    idx: number,
    category?: string
  ): { errors: string[] } {
    const errors: string[] = [];

    if (category && category.toUpperCase() !== 'MARKETING') {
      errors.push(
        `CAROUSEL component (index ${idx}) is only supported for the MARKETING category in WhatsApp Cloud API.`
      );
    }

    const cards = (comp as any).cards;
    if (!Array.isArray(cards) || cards.length < 2 || cards.length > 10) {
      errors.push(
        `CAROUSEL component (index ${idx}) must contain between 2 and 10 cards (found ${Array.isArray(cards) ? cards.length : 0}).`
      );
      return { errors };
    }

    let firstCardHeaderFormat: string | null = null;
    const firstCardButtonsComp = cards[0]?.components?.find((c: any) => c.type === 'BUTTONS');
    const firstCardButtons: any[] = Array.isArray(firstCardButtonsComp?.buttons) ? firstCardButtonsComp.buttons : [];
    const firstCardButtonsCount = firstCardButtons.length;

    for (let c = 0; c < cards.length; c++) {
      const card = cards[c];
      if (!card || typeof card !== 'object' || !Array.isArray(card.components)) {
        errors.push(`Carousel card ${c + 1} must contain a valid components array.`);
        continue;
      }

      const cardComps = card.components;
      const headerComp = cardComps.find((cp: any) => cp.type === 'HEADER');
      const bodyComp = cardComps.find((cp: any) => cp.type === 'BODY');
      const buttonsComp = cardComps.find((cp: any) => cp.type === 'BUTTONS');

      // 1. Header validation
      if (!headerComp) {
        errors.push(`Carousel card ${c + 1} requires a HEADER component (IMAGE or VIDEO).`);
      } else {
        const fmt = String(headerComp.format || '').toUpperCase();
        if (fmt !== 'IMAGE' && fmt !== 'VIDEO') {
          errors.push(
            `Carousel card ${c + 1} header format must be IMAGE or VIDEO (found: "${headerComp.format}"). DOCUMENT, PDF, and AUDIO are strictly rejected.`
          );
        } else {
          if (!firstCardHeaderFormat) {
            firstCardHeaderFormat = fmt;
          } else if (fmt !== firstCardHeaderFormat) {
            errors.push(
              `All carousel cards must share the identical media format. Card 1 is ${firstCardHeaderFormat}, but card ${c + 1} is ${fmt}.`
            );
          }
        }

        // Check sample handle if provided in example
        const ex = (headerComp as any).example;
        if (ex && ex.header_handle) {
          if (!Array.isArray(ex.header_handle) || ex.header_handle.length === 0) {
            errors.push(`Carousel card ${c + 1} header example.header_handle must be a non-empty array of handles.`);
          } else {
            const handle = ex.header_handle[0];
            if (typeof handle !== 'string' || !handle.trim()) {
              errors.push(`Carousel card ${c + 1} header handle must be a non-empty string.`);
            } else if (
              handle.startsWith('http://') ||
              handle.startsWith('https://') ||
              handle.startsWith('blob:') ||
              handle.startsWith('data:') ||
              handle.startsWith('/api/')
            ) {
              errors.push(
                `Carousel card ${c + 1} header_handle cannot be a raw HTTP URL or blob URL. Meta requires a genuine upload session handle from the Resumable Upload API.`
              );
            }
          }
        }
      }

      // 2. Body validation
      if (!bodyComp || !bodyComp.text || typeof bodyComp.text !== 'string' || bodyComp.text.trim() === '') {
        errors.push(`Carousel card ${c + 1} requires a non-empty BODY component text.`);
      } else {
        if (bodyComp.text.length > 160) {
          errors.push(
            `Carousel card ${c + 1} BODY text exceeds maximum length of 160 characters (found: ${bodyComp.text.length}).`
          );
        }

        const bodyMatches = bodyComp.text.match(/\{\{(\d+)\}\}/g) || [];
        if (bodyMatches.length > 0) {
          const bodyEx = (bodyComp as any).example;
          if (
            bodyEx &&
            (!bodyEx.body_text ||
              !Array.isArray(bodyEx.body_text) ||
              !Array.isArray(bodyEx.body_text[0]) ||
              bodyEx.body_text[0].length !== bodyMatches.length)
          ) {
            errors.push(
              `Carousel card ${c + 1} BODY contains ${bodyMatches.length} variable(s) but example.body_text does not match the variable count.`
            );
          }
        }
      }

      // 3. Buttons validation
      const currentButtons: any[] = buttonsComp && Array.isArray(buttonsComp.buttons) ? buttonsComp.buttons : [];
      if (currentButtons.length > 2) {
        errors.push(`Carousel card ${c + 1} cannot have more than 2 buttons (found: ${currentButtons.length}).`);
      }
      if (currentButtons.length !== firstCardButtonsCount) {
        errors.push(
          `Inconsistent carousel card structures: Card ${c + 1} has ${currentButtons.length} button(s), but Card 1 has ${firstCardButtonsCount}. All cards must have the same button configuration.`
        );
      }

      for (let b = 0; b < currentButtons.length; b++) {
        const btn = currentButtons[b];
        const bType = String(btn?.type || '').toUpperCase();
        if (!['QUICK_REPLY', 'URL'].includes(bType)) {
          errors.push(
            `Carousel card ${c + 1} button ${b + 1} has unsupported type "${btn?.type}". Supported: QUICK_REPLY, URL.`
          );
        }
        if (!btn?.text || btn.text.trim() === '') {
          errors.push(`Carousel card ${c + 1} button ${b + 1} must have non-empty text.`);
        } else if (btn.text.length > 25) {
          errors.push(
            `Carousel card ${c + 1} button ${b + 1} text exceeds maximum length of 25 characters (found: ${btn.text.length}).`
          );
        }

        // Ensure button types match across all cards in identical sequence
        if (c > 0 && firstCardButtons[b]) {
          const firstBType = String(firstCardButtons[b].type || '').toUpperCase();
          if (bType !== firstBType) {
            errors.push(
              `Carousel card ${c + 1} button ${b + 1} type (${bType}) must match Card 1 button ${b + 1} type (${firstBType}). All cards must have matching button types in the same order.`
            );
          }
        }

        if (bType === 'URL') {
          if (!btn.url || typeof btn.url !== 'string' || !btn.url.trim()) {
            errors.push(`Carousel card ${c + 1} URL button ${b + 1} requires a valid URL.`);
          } else {
            const hasVar = /\{\{(\d+)\}\}/.test(btn.url);
            if (hasVar && (!Array.isArray(btn.example) || btn.example.length === 0)) {
              errors.push(
                `Carousel card ${c + 1} URL button ${b + 1} has dynamic variables in the URL ("${btn.url}") and requires an example array (e.g. example: ["sample_param"]).`
              );
            }
          }
        }
      }
    }

    return { errors };
  }
}

export const templateValidationService = new TemplateValidationService();
export default templateValidationService;
