import React, { useState, useEffect } from 'react';
import {
  X,
  UserPlus,
  Plus,
  Trash2,
  AlertCircle,
  Check,
  ChevronDown,
} from 'lucide-react';
import type { Contact, ContactStage } from '../../types';
import { api } from '../../api/client';
import { COUNTRY_CODES, STAGE_OPTIONS, STATUS_OPTIONS } from './EditLeadModal';
import './AddLeadModal.css';

export interface AddLeadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (newContact: Contact) => void;
  existingTags?: Array<{ name: string; count?: number }>;
}

export interface CustomColumnEntry {
  id: string;
  name: string;
  value: string;
}

export const AddLeadModal: React.FC<AddLeadModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  existingTags = [],
}) => {
  // Form State
  const [name, setName] = useState('');
  const [dialCode, setDialCode] = useState('+91');
  const [nationalPhone, setNationalPhone] = useState('');
  const [email, setEmail] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [isTagSuggestionsOpen, setIsTagSuggestionsOpen] = useState(false);
  const [status, setStatus] = useState('ACTIVE');
  const [stage, setStage] = useState<ContactStage>('NEW_LEAD');
  const [expectedBusiness, setExpectedBusiness] = useState('');
  const [customFields, setCustomFields] = useState<CustomColumnEntry[]>([]);

  // Validation & Loading State
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [backendError, setBackendError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Reset form when opened
  useEffect(() => {
    if (isOpen) {
      setName('');
      setDialCode('+91');
      setNationalPhone('');
      setEmail('');
      setTags([]);
      setTagInput('');
      setIsTagSuggestionsOpen(false);
      setStatus('ACTIVE');
      setStage('NEW_LEAD');
      setExpectedBusiness('');
      setCustomFields([]);
      setErrors({});
      setBackendError(null);
      setIsSubmitting(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  // Tag Handlers
  const handleAddTag = (tagToAdd?: string) => {
    const raw = tagToAdd !== undefined ? tagToAdd : tagInput;
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return;
    if (!tags.includes(trimmed)) {
      setTags([...tags, trimmed]);
    }
    setTagInput('');
    setIsTagSuggestionsOpen(false);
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

  // Filter existing tags for autocomplete
  const filteredTagSuggestions = existingTags
    .map((t) => t.name)
    .filter(
      (t) =>
        !tags.includes(t.toLowerCase()) &&
        t.toLowerCase().includes(tagInput.trim().toLowerCase())
    );

  // Custom Column Handlers
  const handleAddCustomColumn = () => {
    const newEntry: CustomColumnEntry = {
      id: `cf-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      name: '',
      value: '',
    };
    setCustomFields([...customFields, newEntry]);
  };

  const handleUpdateCustomColumn = (
    id: string,
    field: 'name' | 'value',
    val: string
  ) => {
    setCustomFields(
      customFields.map((cf) => (cf.id === id ? { ...cf, [field]: val } : cf))
    );
  };

  const handleRemoveCustomColumn = (id: string) => {
    setCustomFields(customFields.filter((cf) => cf.id !== id));
  };

  // Form Validation
  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!name.trim()) {
      newErrors.name = 'Contact name is required.';
    }

    const cleanNational = nationalPhone.replace(/[^\d]/g, '');
    const cleanDial = dialCode.replace(/[^\d]/g, '');
    const totalDigits = cleanNational.startsWith(cleanDial)
      ? cleanNational
      : `${cleanDial}${cleanNational}`;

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

    // Validate custom fields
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
      const normalizedPhone = cleanNational.startsWith(cleanDial)
        ? cleanNational
        : `${cleanDial}${cleanNational}`;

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

      const payload = {
        name: name.trim(),
        phone: normalizedPhone,
        email: email.trim() || undefined,
        stage,
        status,
        expectedBusiness: parsedExpectedBusiness,
        customFields: Object.keys(customFieldsObj).length > 0 ? customFieldsObj : undefined,
        tags,
        marketingConsent: true,
        utilityConsent: true,
        consentSource: 'CRM_MANUAL',
        consentProof: 'Manual lead entry via CRM dashboard',
      };

      const res = await api.contacts.createContact(payload);

      if (res.success && res.contact) {
        onSuccess(res.contact);
        onClose();
      } else {
        setBackendError(res.error || 'Failed to create contact.');
      }
    } catch (err: any) {
      setBackendError(err.message || 'An error occurred while creating contact.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="add-lead-backdrop"
      onClick={onClose}
      data-testid="add-lead-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-lead-title"
    >
      <div
        className="add-lead-modal"
        onClick={(e) => e.stopPropagation()}
        data-testid="add-lead-modal"
      >
        {/* FIXED HEADER */}
        <header className="add-lead-header">
          <div className="add-lead-header-left">
            <div className="add-lead-header-icon">
              <UserPlus size={18} />
            </div>
            <div className="add-lead-title-group">
              <h3
                id="add-lead-title"
                className="add-lead-title"
                aria-label="Add a new lead (Create New Contact)"
              >
                Add a new lead
              </h3>
              <p className="add-lead-subtitle">
                Fill in each field — add your own columns at the bottom.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="add-lead-close-btn"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </header>

        {/* SCROLLABLE FORM BODY */}
        <form onSubmit={handleSubmit} className="add-lead-body" noValidate>
          {backendError && (
            <div className="add-lead-error-banner" role="alert">
              <AlertCircle size={16} />
              <span>{backendError}</span>
            </div>
          )}

          {/* CONTACT SECTION */}
          <div className="add-lead-section-header">Contact</div>

          {/* Name * */}
          <div className="add-lead-group">
            <label className="add-lead-label" htmlFor="add-lead-name">
              Name <span className="required-star">*</span>
            </label>
            <input
              id="add-lead-name"
              type="text"
              placeholder="John Doe"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={`add-lead-input ${errors.name ? 'has-error' : ''}`}
              data-testid="create-name-input"
              autoFocus
            />
            {errors.name && (
              <span className="add-lead-field-error">{errors.name}</span>
            )}
          </div>

          {/* Phone * */}
          <div className="add-lead-group">
            <label className="add-lead-label" htmlFor="add-lead-phone">
              Phone <span className="required-star">*</span>
            </label>
            <div
              className={`add-lead-phone-group ${errors.phone ? 'has-error' : ''}`}
            >
              <div className="add-lead-country-select-wrap">
                <select
                  value={dialCode}
                  onChange={(e) => setDialCode(e.target.value)}
                  className="add-lead-country-select"
                  aria-label="Country calling code"
                >
                  {COUNTRY_CODES.map((c) => (
                    <option key={c.code + c.country} value={c.code}>
                      {c.flag} {c.code}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} className="add-lead-country-chevron" />
              </div>
              <input
                id="add-lead-phone"
                type="tel"
                placeholder="9876543210"
                value={nationalPhone}
                onChange={(e) => setNationalPhone(e.target.value)}
                className="add-lead-phone-input"
                data-testid="create-phone-input"
              />
            </div>
            {errors.phone && (
              <span className="add-lead-field-error">{errors.phone}</span>
            )}
          </div>

          {/* Email */}
          <div className="add-lead-group">
            <label className="add-lead-label" htmlFor="add-lead-email">
              Email
            </label>
            <input
              id="add-lead-email"
              type="email"
              placeholder="john@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={`add-lead-input ${errors.email ? 'has-error' : ''}`}
              data-testid="input-add-lead-email"
            />
            {errors.email && (
              <span className="add-lead-field-error">{errors.email}</span>
            )}
          </div>

          {/* Tags */}
          <div className="add-lead-group" style={{ position: 'relative' }}>
            <label className="add-lead-label" htmlFor="add-lead-tag-input">
              Tags
            </label>
            <div className="add-lead-tags-container">
              {tags.map((t) => (
                <span key={t} className="add-lead-tag-chip">
                  <span>{t}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveTag(t)}
                    className="add-lead-tag-chip-remove"
                    aria-label={`Remove tag ${t}`}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
              <input
                id="add-lead-tag-input"
                type="text"
                placeholder={tags.length === 0 ? 'Type to search or add tags...' : ''}
                value={tagInput}
                onChange={(e) => {
                  setTagInput(e.target.value);
                  setIsTagSuggestionsOpen(true);
                }}
                onFocus={() => setIsTagSuggestionsOpen(true)}
                onBlur={() => {
                  // Slight delay so suggestion click registers
                  setTimeout(() => setIsTagSuggestionsOpen(false), 200);
                }}
                onKeyDown={handleKeyDownTag}
                className="add-lead-tag-input"
                data-testid="input-add-lead-tags"
              />
            </div>
            {isTagSuggestionsOpen && filteredTagSuggestions.length > 0 && (
              <div className="add-lead-tag-suggestions">
                {filteredTagSuggestions.slice(0, 6).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className="add-lead-tag-suggestion-item"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleAddTag(st);
                    }}
                  >
                    <span>{st}</span>
                    <Plus size={12} />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* DETAILS SECTION */}
          <div className="add-lead-section-header">Details</div>

          {/* Status & Stage (Two-Column Layout) */}
          <div className="add-lead-two-col">
            <div className="add-lead-group">
              <label className="add-lead-label" htmlFor="add-lead-status">
                Status
              </label>
              <div className="add-lead-select-wrap">
                <select
                  id="add-lead-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="add-lead-select"
                  data-testid="select-add-lead-status"
                >
                  {STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} className="add-lead-select-chevron" />
              </div>
            </div>

            <div className="add-lead-group">
              <label className="add-lead-label" htmlFor="add-lead-stage">
                Stage
              </label>
              <div className="add-lead-select-wrap">
                <select
                  id="add-lead-stage"
                  value={stage}
                  onChange={(e) => setStage(e.target.value as ContactStage)}
                  className="add-lead-select"
                  data-testid="select-add-lead-stage"
                >
                  {STAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} className="add-lead-select-chevron" />
              </div>
            </div>
          </div>

          {/* Expected business (₹) */}
          <div className="add-lead-group">
            <label className="add-lead-label" htmlFor="add-lead-expected-business">
              Expected business (₹)
            </label>
            <input
              id="add-lead-expected-business"
              type="number"
              min="0"
              placeholder="e.g. 10000"
              value={expectedBusiness}
              onChange={(e) => setExpectedBusiness(e.target.value)}
              className={`add-lead-input ${errors.expectedBusiness ? 'has-error' : ''}`}
              data-testid="input-add-lead-expected-business"
            />
            {errors.expectedBusiness && (
              <span className="add-lead-field-error">{errors.expectedBusiness}</span>
            )}
          </div>

          {/* CUSTOM FIELDS SECTION */}
          {customFields.length > 0 && (
            <div className="add-lead-custom-fields-list">
              <div className="add-lead-section-header" style={{ marginTop: '0.4rem' }}>
                Custom Columns
              </div>
              {customFields.map((cf) => {
                const colError = errors[`col-${cf.id}`];
                return (
                  <div key={cf.id} className="add-lead-group">
                    <div className="add-lead-custom-col-row">
                      <input
                        type="text"
                        placeholder="Column name"
                        value={cf.name}
                        onChange={(e) =>
                          handleUpdateCustomColumn(cf.id, 'name', e.target.value)
                        }
                        className={`add-lead-custom-col-name ${colError ? 'has-error' : ''}`}
                        aria-label="Column name"
                      />
                      <input
                        type="text"
                        placeholder="Value"
                        value={cf.value}
                        onChange={(e) =>
                          handleUpdateCustomColumn(cf.id, 'value', e.target.value)
                        }
                        className="add-lead-custom-col-val"
                        aria-label="Column value"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemoveCustomColumn(cf.id)}
                        className="add-lead-btn-del-col"
                        title="Remove column"
                        aria-label="Remove column"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    {colError && (
                      <span className="add-lead-field-error">{colError}</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* + Add another column button */}
          <button
            type="button"
            onClick={handleAddCustomColumn}
            className="add-lead-btn-add-column"
            data-testid="btn-add-custom-column"
          >
            <Plus size={15} />
            <span>Add another column</span>
          </button>
        </form>

        {/* FIXED FOOTER */}
        <footer className="add-lead-footer">
          <button
            type="button"
            className="btn-add-lead-cancel"
            onClick={onClose}
            disabled={isSubmitting}
            data-testid="btn-cancel-add-lead"
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn-add-lead-submit"
            onClick={handleSubmit}
            disabled={isSubmitting}
            data-testid="submit-create-contact"
          >
            <Check size={15} />
            <span>{isSubmitting ? 'Adding Lead...' : 'Add lead'}</span>
          </button>
        </footer>
      </div>
    </div>
  );
};
