import React, { useState, useEffect } from 'react';
import {
  X,
  Edit3,
  Plus,
  Trash2,
  AlertCircle,
  Save,
  Tag as TagIcon,
  Phone,
  Mail,
  User,
  DollarSign,
  Layers,
} from 'lucide-react';
import type { Contact, ContactStage } from '../../types';
import { api } from '../../api/client';
import './EditLeadModal.css';

export interface EditLeadModalProps {
  contact: Contact | null;
  isOpen: boolean;
  onClose: () => void;
  onSaveSuccess: (updatedContact: Contact) => void;
  existingTags?: Array<{ name: string; count?: number }>;
}

export interface CustomFieldEntry {
  id: string;
  name: string;
  value: string;
}

export const COUNTRY_CODES = [
  { code: '+91', country: 'India', flag: '🇮🇳' },
  { code: '+1', country: 'USA / Canada', flag: '🇺🇸' },
  { code: '+44', country: 'UK', flag: '🇬🇧' },
  { code: '+971', country: 'UAE', flag: '🇦🇪' },
  { code: '+966', country: 'Saudi Arabia', flag: '🇸🇦' },
  { code: '+61', country: 'Australia', flag: '🇦🇺' },
  { code: '+65', country: 'Singapore', flag: '🇸🇬' },
  { code: '+49', country: 'Germany', flag: '🇩🇪' },
  { code: '+33', country: 'France', flag: '🇫🇷' },
  { code: '+55', country: 'Brazil', flag: '🇧🇷' },
  { code: '+27', country: 'South Africa', flag: '🇿🇦' },
  { code: '+92', country: 'Pakistan', flag: '🇵🇰' },
  { code: '+880', country: 'Bangladesh', flag: '🇧🇩' },
  { code: '+62', country: 'Indonesia', flag: '🇮🇩' },
  { code: '+60', country: 'Malaysia', flag: '🇲🇾' },
  { code: '+63', country: 'Philippines', flag: '🇵🇭' },
];

export const STAGE_OPTIONS: Array<{ value: ContactStage; label: string }> = [
  { value: 'NEW_LEAD', label: 'New Lead' },
  { value: 'LEAD', label: 'Lead' },
  { value: 'CONTACTED', label: 'Contacted' },
  { value: 'DEMO', label: 'Demo' },
  { value: 'CLIENT', label: 'Client' },
  { value: 'NOT_INTERESTED', label: 'Not Interested' },
];

export const STATUS_OPTIONS = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'OPTED_OUT', label: 'Opted Out' },
  { value: 'INACTIVE', label: 'Inactive' },
  { value: 'ARCHIVED', label: 'Archived' },
];

/**
 * Parses a stored raw phone number into calling code and national number.
 */
export function parsePhoneNumber(rawPhone: string): { dialCode: string; nationalNumber: string } {
  if (!rawPhone) return { dialCode: '+91', nationalNumber: '' };

  let digits = rawPhone.replace(/[^\d]/g, '');

  // Sorted by length descending so +971 or +880 match before +9 or +8
  const sortedCodes = [...COUNTRY_CODES].sort((a, b) => b.code.length - a.code.length);

  for (const c of sortedCodes) {
    const codeDigits = c.code.replace('+', '');
    if (digits.startsWith(codeDigits)) {
      const rest = digits.slice(codeDigits.length);
      if (rest.length >= 5) {
        return { dialCode: c.code, nationalNumber: rest };
      }
    }
  }

  // Default fallback if no recognized code prefix matched
  if (digits.length > 10 && digits.startsWith('91')) {
    return { dialCode: '+91', nationalNumber: digits.slice(2) };
  }

  return { dialCode: '+91', nationalNumber: digits };
}

export const EditLeadModal: React.FC<EditLeadModalProps> = ({
  contact,
  isOpen,
  onClose,
  onSaveSuccess,
  existingTags = [],
}) => {
  // Form State
  const [name, setName] = useState('');
  const [dialCode, setDialCode] = useState('+91');
  const [nationalPhone, setNationalPhone] = useState('');
  const [email, setEmail] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [stage, setStage] = useState<ContactStage>('NEW_LEAD');
  const [expectedBusiness, setExpectedBusiness] = useState('');
  const [customFields, setCustomFields] = useState<CustomFieldEntry[]>([]);

  // UI / Validation State
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [backendError, setBackendError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Sync state whenever the selected contact changes or modal opens
  useEffect(() => {
    if (isOpen && contact) {
      setName(contact.name || '');
      const parsed = parsePhoneNumber(contact.phone || '');
      setDialCode(parsed.dialCode);
      setNationalPhone(parsed.nationalNumber);
      setEmail(contact.email || '');
      setTags(Array.isArray(contact.tags) ? [...contact.tags] : []);
      setTagInput('');

      // Status derivation
      const initialStatus = contact.status
        ? contact.status
        : contact.optedOut
        ? 'OPTED_OUT'
        : 'ACTIVE';
      setStatus(initialStatus);

      // Stage
      const initialStage = (contact.stage as ContactStage) || 'NEW_LEAD';
      setStage(initialStage);

      // Expected Business
      setExpectedBusiness(
        contact.expectedBusiness !== undefined && contact.expectedBusiness !== null
          ? String(contact.expectedBusiness)
          : ''
      );

      // Custom fields
      const entries: CustomFieldEntry[] = [];
      if (contact.customFields && typeof contact.customFields === 'object') {
        Object.entries(contact.customFields).forEach(([key, val], idx) => {
          entries.push({
            id: `cf-${idx}-${Date.now()}`,
            name: key,
            value: String(val ?? ''),
          });
        });
      }
      setCustomFields(entries);

      setErrors({});
      setBackendError(null);
      setIsSubmitting(false);
    }
  }, [isOpen, contact]);

  if (!isOpen || !contact) return null;

  // Tag Handlers
  const handleAddTag = () => {
    const trimmed = tagInput.trim().toLowerCase();
    if (!trimmed) return;
    if (tags.includes(trimmed)) {
      setTagInput('');
      return;
    }
    setTags([...tags, trimmed]);
    setTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTags(tags.filter((t) => t !== tagToRemove));
  };

  const handleKeyDownTag = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddTag();
    }
  };

  // Custom Column Handlers
  const handleAddCustomColumn = () => {
    const newEntry: CustomFieldEntry = {
      id: `cf-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: '',
      value: '',
    };
    setCustomFields([...customFields, newEntry]);
  };

  const handleUpdateCustomColumn = (id: string, field: 'name' | 'value', val: string) => {
    setCustomFields(
      customFields.map((cf) => (cf.id === id ? { ...cf, [field]: val } : cf))
    );
  };

  const handleRemoveCustomColumn = (id: string) => {
    setCustomFields(customFields.filter((cf) => cf.id !== id));
  };

  // Validation
  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!name.trim()) {
      newErrors.name = 'Contact name is required.';
    }

    const cleanNational = nationalPhone.replace(/[^\d]/g, '');
    const cleanDial = dialCode.replace(/[^\d]/g, '');
    const totalDigits = `${cleanDial}${cleanNational}`;

    if (!cleanNational) {
      newErrors.phone = 'Phone number is required.';
    } else if (totalDigits.length < 7 || totalDigits.length > 15) {
      newErrors.phone = 'Phone number must contain between 7 and 15 digits (including country code).';
    }

    if (email.trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email.trim())) {
        newErrors.email = 'Please enter a valid email address.';
      }
    }

    if (expectedBusiness.trim()) {
      const num = Number(expectedBusiness.trim());
      if (isNaN(num) || num < 0) {
        newErrors.expectedBusiness = 'Expected business must be a non-negative number.';
      }
    }

    // Validate custom column names
    const seenNames = new Set<string>();
    for (const cf of customFields) {
      const trimmedName = cf.name.trim();
      if (!trimmedName && cf.value.trim()) {
        newErrors[`col-${cf.id}`] = 'Column name cannot be empty.';
      } else if (trimmedName) {
        if (trimmedName.includes('$') || trimmedName.includes('.')) {
          newErrors[`col-${cf.id}`] = "Column name cannot contain '$' or '.'";
        } else if (seenNames.has(trimmedName.toLowerCase())) {
          newErrors[`col-${cf.id}`] = `Duplicate column name: "${trimmedName}".`;
        }
        seenNames.add(trimmedName.toLowerCase());
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // Submit Handler
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBackendError(null);

    if (!validateForm()) {
      return;
    }

    setIsSubmitting(true);

    try {
      const cleanNational = nationalPhone.replace(/[^\d]/g, '');
      const cleanDial = dialCode.replace(/[^\d]/g, '');
      const normalizedPhone = `${cleanDial}${cleanNational}`;

      // Assemble custom fields object
      const customFieldsObj: Record<string, string> = {};
      customFields.forEach((cf) => {
        const key = cf.name.trim();
        if (key) {
          customFieldsObj[key] = cf.value.trim();
        }
      });

      const parsedExpectedBusiness = expectedBusiness.trim()
        ? Number(expectedBusiness.trim())
        : 0;

      const payload: Record<string, any> = {
        name: name.trim(),
        phone: normalizedPhone,
        email: email.trim() || undefined,
        stage,
        status,
        expectedBusiness: parsedExpectedBusiness,
        tags,
        customFields: customFieldsObj,
      };

      // Compliance preservation
      if (status === 'OPTED_OUT') {
        payload.optedOut = true;
      } else if (status === 'ACTIVE') {
        payload.optedOut = false;
      }

      const res = await api.contacts.updateContact(contact._id, payload);

      if (res.success && res.contact) {
        onSaveSuccess(res.contact);
        onClose();
      } else {
        setBackendError(res.error || 'Failed to update contact details.');
      }
    } catch (err: any) {
      setBackendError(err.message || 'An error occurred while saving contact changes.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="edit-lead-backdrop"
      onClick={onClose}
      data-testid="edit-lead-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-lead-title"
    >
      <div
        className="edit-lead-modal"
        onClick={(e) => e.stopPropagation()}
        data-testid="edit-lead-modal"
      >
        {/* FIXED HEADER */}
        <header className="edit-lead-header">
          <div className="edit-lead-header-left">
            <div className="edit-lead-header-icon">
              <Edit3 size={18} />
            </div>
            <div className="edit-lead-title-group">
              <h2 id="edit-lead-title">Edit Lead</h2>
              <p>Fill in each field — add your own columns at the bottom.</p>
            </div>
          </div>
          <button
            type="button"
            className="edit-lead-close-btn"
            onClick={onClose}
            aria-label="Close modal"
            data-testid="btn-close-edit-lead"
          >
            <X size={18} />
          </button>
        </header>

        {/* SCROLLABLE FORM BODY */}
        <form id="edit-lead-form" onSubmit={handleSubmit} className="edit-lead-body">
          {backendError && (
            <div className="edit-lead-error-banner" role="alert" data-testid="edit-lead-error-banner">
              <AlertCircle size={16} className="text-red-400 flex-shrink-0" />
              <span>{backendError}</span>
            </div>
          )}

          {/* CONTACT SECTION */}
          <div className="edit-lead-section">
            <h3 className="edit-lead-section-title">
              <User size={13} /> Contact Information
            </h3>

            {/* Name */}
            <div className="edit-form-group">
              <label htmlFor="edit-lead-name">
                Name <span className="required-star">*</span>
              </label>
              <input
                id="edit-lead-name"
                type="text"
                className={`edit-form-input ${errors.name ? 'has-error' : ''}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Enter lead name"
                data-testid="input-edit-lead-name"
                disabled={isSubmitting}
              />
              {errors.name && <span className="edit-field-error">{errors.name}</span>}
            </div>

            {/* Phone */}
            <div className="edit-form-group">
              <label htmlFor="edit-lead-phone">
                Phone <span className="required-star">*</span>
              </label>
              <div className="phone-composite-wrap">
                <select
                  value={dialCode}
                  onChange={(e) => setDialCode(e.target.value)}
                  className="country-code-select"
                  aria-label="Country calling code"
                  data-testid="select-country-code"
                  disabled={isSubmitting}
                >
                  {COUNTRY_CODES.map((c) => (
                    <option key={`${c.code}-${c.country}`} value={c.code}>
                      {c.flag} {c.code} ({c.country})
                    </option>
                  ))}
                </select>
                <input
                  id="edit-lead-phone"
                  type="tel"
                  className={`edit-form-input phone-number-input ${errors.phone ? 'has-error' : ''}`}
                  value={nationalPhone}
                  onChange={(e) => setNationalPhone(e.target.value)}
                  placeholder="e.g. 9876543210"
                  data-testid="input-edit-lead-phone"
                  disabled={isSubmitting}
                />
              </div>
              {errors.phone && <span className="edit-field-error">{errors.phone}</span>}
            </div>

            {/* Email */}
            <div className="edit-form-group">
              <label htmlFor="edit-lead-email">Email</label>
              <input
                id="edit-lead-email"
                type="email"
                className={`edit-form-input ${errors.email ? 'has-error' : ''}`}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="lead@example.com"
                data-testid="input-edit-lead-email"
                disabled={isSubmitting}
              />
              {errors.email && <span className="edit-field-error">{errors.email}</span>}
            </div>

            {/* Tags */}
            <div className="edit-form-group">
              <label>Tags</label>
              {tags.length > 0 && (
                <div className="tags-chips-container" data-testid="edit-lead-tags-container">
                  {tags.map((t) => (
                    <span key={t} className="tag-chip-removable" data-testid={`tag-chip-${t}`}>
                      <TagIcon size={11} />
                      <span>{t}</span>
                      <button
                        type="button"
                        className="tag-chip-remove-btn"
                        onClick={() => handleRemoveTag(t)}
                        aria-label={`Remove tag ${t}`}
                        data-testid={`btn-remove-tag-${t}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="tag-add-row">
                <input
                  type="text"
                  className="edit-form-input"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={handleKeyDownTag}
                  placeholder="Add a tag and press Enter"
                  data-testid="input-add-tag"
                  disabled={isSubmitting}
                />
                <button
                  type="button"
                  className="tag-add-btn"
                  onClick={handleAddTag}
                  data-testid="btn-add-tag"
                  disabled={isSubmitting || !tagInput.trim()}
                >
                  <Plus size={13} />
                  <span>Add Tag</span>
                </button>
              </div>
            </div>
          </div>

          {/* DETAILS SECTION */}
          <div className="edit-lead-section">
            <h3 className="edit-lead-section-title">
              <Layers size={13} /> Details & Pipeline
            </h3>

            <div className="edit-lead-grid-2">
              {/* Status */}
              <div className="edit-form-group">
                <label htmlFor="edit-lead-status">Status</label>
                <select
                  id="edit-lead-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="edit-form-select"
                  data-testid="select-edit-lead-status"
                  disabled={isSubmitting}
                >
                  {STATUS_OPTIONS.map((st) => (
                    <option key={st.value} value={st.value}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Stage */}
              <div className="edit-form-group">
                <label htmlFor="edit-lead-stage">Stage</label>
                <select
                  id="edit-lead-stage"
                  value={stage}
                  onChange={(e) => setStage(e.target.value as ContactStage)}
                  className="edit-form-select"
                  data-testid="select-edit-lead-stage"
                  disabled={isSubmitting}
                >
                  {STAGE_OPTIONS.map((st) => (
                    <option key={st.value} value={st.value}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Expected Business (₹) */}
            <div className="edit-form-group">
              <label htmlFor="edit-lead-expected-business">Expected Business (₹)</label>
              <div className="currency-input-wrap">
                <span className="currency-prefix">₹</span>
                <input
                  id="edit-lead-expected-business"
                  type="number"
                  step="any"
                  min="0"
                  className={`edit-form-input currency-input ${
                    errors.expectedBusiness ? 'has-error' : ''
                  }`}
                  value={expectedBusiness}
                  onChange={(e) => setExpectedBusiness(e.target.value)}
                  placeholder="0"
                  data-testid="input-edit-lead-expected-business"
                  disabled={isSubmitting}
                />
              </div>
              {errors.expectedBusiness && (
                <span className="edit-field-error">{errors.expectedBusiness}</span>
              )}
            </div>
          </div>

          {/* CUSTOM COLUMNS SECTION */}
          <div className="edit-lead-section">
            <div className="custom-columns-header-row">
              <h3 className="edit-lead-section-title" style={{ borderBottom: 'none', paddingBottom: 0 }}>
                Custom Columns
              </h3>
              <button
                type="button"
                className="btn-add-column"
                onClick={handleAddCustomColumn}
                data-testid="btn-add-custom-column"
                disabled={isSubmitting}
              >
                <Plus size={13} />
                <span>Add another column</span>
              </button>
            </div>

            {customFields.length === 0 ? (
              <div className="custom-columns-empty">
                No custom columns added yet. Click &quot;Add another column&quot; to configure custom lead attributes.
              </div>
            ) : (
              <div className="space-y-2" data-testid="custom-columns-container">
                {customFields.map((cf) => (
                  <div key={cf.id} className="space-y-1">
                    <div className="custom-column-row">
                      <input
                        type="text"
                        className="edit-form-input custom-col-name"
                        placeholder="Column Name (e.g. City)"
                        value={cf.name}
                        onChange={(e) => handleUpdateCustomColumn(cf.id, 'name', e.target.value)}
                        data-testid={`input-custom-col-name-${cf.id}`}
                        disabled={isSubmitting}
                      />
                      <input
                        type="text"
                        className="edit-form-input custom-col-value"
                        placeholder="Value"
                        value={cf.value}
                        onChange={(e) => handleUpdateCustomColumn(cf.id, 'value', e.target.value)}
                        data-testid={`input-custom-col-value-${cf.id}`}
                        disabled={isSubmitting}
                      />
                      <button
                        type="button"
                        className="btn-remove-custom-col"
                        onClick={() => handleRemoveCustomColumn(cf.id)}
                        aria-label="Remove column"
                        title="Remove custom column"
                        data-testid={`btn-remove-custom-col-${cf.id}`}
                        disabled={isSubmitting}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    {errors[`col-${cf.id}`] && (
                      <span className="edit-field-error block">{errors[`col-${cf.id}`]}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </form>

        {/* FIXED FOOTER */}
        <footer className="edit-lead-footer">
          <button
            type="button"
            className="btn-edit-cancel"
            onClick={onClose}
            data-testid="btn-cancel-edit-lead"
            disabled={isSubmitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="edit-lead-form"
            onClick={handleSubmit}
            className="btn-edit-save"
            data-testid="btn-save-edit-lead"
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <>
                <span className="edit-lead-spinner" />
                <span>Saving...</span>
              </>
            ) : (
              <>
                <Save size={14} />
                <span>Save Changes</span>
              </>
            )}
          </button>
        </footer>
      </div>
    </div>
  );
};

export default EditLeadModal;
