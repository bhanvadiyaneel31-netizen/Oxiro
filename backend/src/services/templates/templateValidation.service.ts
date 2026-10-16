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
        const bodyRes = this.validateBodyComponent(comp, i);
        errors.push(...bodyRes.errors);
        totalVariables += bodyRes.variableCount;
      } else if (type === 'HEADER') {
        headerCount++;
        const headerRes = this.validateHeaderComponent(comp, i);
        errors.push(...headerRes.errors);
        totalVariables += headerRes.variableCount;
      } else if (type === 'FOOTER') {
        footerCount++;
        const footerRes = this.validateFooterComponent(comp, i);
        errors.push(...footerRes.errors);
      } else if (type === 'BUTTONS') {
        buttonsCount++;
        const buttonsRes = this.validateButtonsComponent(comp, i);
        errors.push(...buttonsRes.errors);
      } else {
        errors.push(`Unsupported component type "${comp.type}". Supported types: HEADER, BODY, FOOTER, BUTTONS.`);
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
  private validateBodyComponent(comp: ITemplateComponent, idx: number): { errors: string[]; variableCount: number } {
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
  private validateHeaderComponent(comp: ITemplateComponent, idx: number): { errors: string[]; variableCount: number } {
    const errors: string[] = [];
    let variableCount = 0;

    const validFormats = ['TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT', 'LOCATION'];
    const format = (comp.format || 'TEXT').toUpperCase();

    if (!validFormats.includes(format)) {
      errors.push(`Invalid HEADER format "${comp.format}". Supported formats: ${validFormats.join(', ')}.`);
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
  private validateFooterComponent(comp: ITemplateComponent, idx: number): { errors: string[] } {
    const errors: string[] = [];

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
  private validateButtonsComponent(comp: ITemplateComponent, idx: number): { errors: string[] } {
    const errors: string[] = [];

    const buttons = comp.buttons as any[];
    if (!Array.isArray(buttons) || buttons.length === 0) {
      errors.push(`BUTTONS component (index ${idx}) must contain at least one button.`);
      return { errors };
    }

    if (buttons.length > 10) {
      errors.push(`BUTTONS component exceeds maximum limit of 10 buttons (found ${buttons.length}).`);
    }

    let quickReplyCount = 0;
    const validButtonTypes = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'OTP'];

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
        if (!btn.phone_number || typeof btn.phone_number !== 'string' || btn.phone_number.trim() === '') {
          errors.push(`PHONE_NUMBER button at index ${b} requires a valid "phone_number" field.`);
        } else if (!/^\+?[0-9]{6,20}$/.test(btn.phone_number.trim())) {
          errors.push(`Phone number for button at index ${b} must be a valid international format (e.g. +15551234567).`);
        }
      } else if (btnType === 'OTP') {
        if (!btn.otp_type || !['COPY_CODE', 'ONE_TAP'].includes(btn.otp_type)) {
          errors.push(`OTP button at index ${b} requires otp_type: "COPY_CODE" or "ONE_TAP".`);
        }
      }
    }

    if (quickReplyCount > 3 && buttons.length !== quickReplyCount) {
      errors.push('Cannot mix more than 3 QUICK_REPLY buttons with other button types.');
    }

    return { errors };
  }
}

export const templateValidationService = new TemplateValidationService();
export default templateValidationService;
