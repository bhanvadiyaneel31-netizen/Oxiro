import React, { useState, useEffect, useRef } from 'react';
import { Check, X, Loader2, Plus } from 'lucide-react';
import { COUNTRY_CODES, parsePhoneNumber } from './EditLeadModal';
import { STAGE_CONFIG } from './ContactsView';
import type { Contact, ContactStage, Agent, ContactTagCount } from '../../types';
import './InlineCellEditor.css';

export interface InlineCellEditorProps {
  contact: Contact;
  field: 'name' | 'phone' | 'email' | 'tags' | 'stage' | 'assignedAgentId' | 'expectedBusiness' | string;
  colClassName?: string;
  isEditing: boolean;
  isSaving: boolean;
  onStartEdit: () => void;
  onSave: (field: string, value: any) => Promise<boolean>;
  onCancel: () => void;
  agents?: Agent[];
  existingTags?: ContactTagCount[];
  children: React.ReactNode;
}

export const InlineCellEditor: React.FC<InlineCellEditorProps> = ({
  contact,
  field,
  colClassName = '',
  isEditing,
  isSaving,
  onStartEdit,
  onSave,
  onCancel,
  agents = [],
  existingTags = [],
  children,
}) => {
  // Field-specific draft states
  const [textDraft, setTextDraft] = useState<string>('');
  const [dialCodeDraft, setDialCodeDraft] = useState<string>('+91');
  const [nationalPhoneDraft, setNationalPhoneDraft] = useState<string>('');
  const [stageDraft, setStageDraft] = useState<ContactStage>('NEW_LEAD');
  const [agentDraft, setAgentDraft] = useState<string>('');
  const [tagsDraft, setTagsDraft] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState<string>('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const containerRef = useRef<HTMLTableCellElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);

  // Initialize draft values when edit mode starts
  useEffect(() => {
    if (!isEditing) {
      setValidationError(null);
      return;
    }

    setValidationError(null);

    switch (field) {
      case 'name':
        setTextDraft(contact.name || '');
        break;
      case 'phone': {
        const { dialCode, nationalNumber } = parsePhoneNumber(contact.phone || '');
        setDialCodeDraft(dialCode);
        setNationalPhoneDraft(nationalNumber);
        break;
      }
      case 'email':
        setTextDraft(contact.email || '');
        break;
      case 'stage':
        setStageDraft((contact.stage as ContactStage) || 'NEW_LEAD');
        break;
      case 'assignedAgentId': {
        const assignedId =
          typeof contact.assignedAgentId === 'object' && contact.assignedAgentId
            ? contact.assignedAgentId._id
            : (contact.assignedAgentId as string) || '';
        setAgentDraft(assignedId);
        break;
      }
      case 'tags':
        setTagsDraft([...(contact.tags || [])]);
        setNewTagInput('');
        break;
      case 'expectedBusiness':
        setTextDraft(contact.expectedBusiness !== undefined ? String(contact.expectedBusiness) : '0');
        break;
      default:
        // Custom field
        setTextDraft(contact.customFields?.[field] || '');
        break;
    }
  }, [isEditing, contact, field]);

  // Focus and select text when entering edit mode
  useEffect(() => {
    if (isEditing) {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      } else if (selectRef.current) {
        selectRef.current.focus();
      }
    }
  }, [isEditing]);

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isEditing && !isSaving) {
      onStartEdit();
    }
  };

  const handleCommit = async () => {
    if (isSaving) return;

    setValidationError(null);

    switch (field) {
      case 'name': {
        const trimmed = textDraft.trim();
        await onSave('name', trimmed);
        break;
      }
      case 'phone': {
        const cleanDigits = nationalPhoneDraft.replace(/\D/g, '');
        const codeDigits = dialCodeDraft.replace(/\D/g, '');
        const fullNormalized = `${codeDigits}${cleanDigits}`;

        if (fullNormalized.length < 7 || fullNormalized.length > 15) {
          setValidationError('Phone must be 7-15 digits');
          return;
        }

        await onSave('phone', fullNormalized);
        break;
      }
      case 'email': {
        const trimmed = textDraft.trim().toLowerCase();
        if (trimmed) {
          const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
          if (!emailRegex.test(trimmed)) {
            setValidationError('Invalid email address');
            return;
          }
        }
        await onSave('email', trimmed || undefined);
        break;
      }
      case 'stage': {
        await onSave('stage', stageDraft);
        break;
      }
      case 'assignedAgentId': {
        await onSave('assignedAgentId', agentDraft || null);
        break;
      }
      case 'tags': {
        const finalTags = [...tagsDraft];
        const extra = newTagInput.trim().toLowerCase();
        if (extra && !finalTags.includes(extra)) {
          finalTags.push(extra);
        }
        await onSave('tags', finalTags);
        break;
      }
      case 'expectedBusiness': {
        const num = Number(textDraft);
        if (isNaN(num) || num < 0) {
          setValidationError('Expected business must be ≥ 0');
          return;
        }
        await onSave('expectedBusiness', num);
        break;
      }
      default: {
        // Custom field
        await onSave(field, textDraft.trim());
        break;
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCommit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };

  const handleBlur = (e: React.FocusEvent) => {
    // Only commit if focus moves completely outside this cell container
    if (e.relatedTarget && containerRef.current && containerRef.current.contains(e.relatedTarget as Node)) {
      return;
    }
    handleCommit();
  };

  const handleAddTag = (tagToAdd: string) => {
    const clean = tagToAdd.trim().toLowerCase();
    if (clean && !tagsDraft.includes(clean)) {
      setTagsDraft([...tagsDraft, clean]);
      setNewTagInput('');
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTagsDraft(tagsDraft.filter((t) => t !== tagToRemove));
  };

  // If not editing, render the standard cell with double-click listener
  if (!isEditing) {
    return (
      <td
        ref={containerRef}
        className={`inline-editable-cell ${colClassName}`}
        onDoubleClick={handleDoubleClick}
        title="Double-click to edit"
        data-testid={`cell-${field}-${contact._id}`}
      >
        <div className="cell-content-wrapper">{children}</div>
      </td>
    );
  }

  // Active Edit Mode Cell Rendering
  return (
    <td
      ref={containerRef}
      className={`inline-editable-cell is-editing ${colClassName}`}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      data-testid={`cell-editing-${field}-${contact._id}`}
    >
      <div className="inline-editor-wrapper">
        {/* Saving Overlay Indicator */}
        {isSaving && (
          <div className="inline-editor-saving-indicator" title="Saving changes...">
            <Loader2 size={13} className="spinner-icon" />
          </div>
        )}

        {/* 1. Name Editor */}
        {field === 'name' && (
          <div className="inline-text-editor">
            <input
              ref={inputRef}
              type="text"
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              onBlur={handleBlur}
              disabled={isSaving}
              className="inline-input"
              placeholder="Contact name"
              aria-label="Edit name"
              data-testid={`inline-input-name-${contact._id}`}
            />
          </div>
        )}

        {/* 2. Phone Editor (Country Code + Digits) */}
        {field === 'phone' && (
          <div className="inline-phone-editor">
            <select
              value={dialCodeDraft}
              onChange={(e) => setDialCodeDraft(e.target.value)}
              disabled={isSaving}
              className="inline-dial-select"
              aria-label="Country code"
              data-testid={`inline-select-dialcode-${contact._id}`}
            >
              {COUNTRY_CODES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.flag} {c.code}
                </option>
              ))}
            </select>
            <input
              ref={inputRef}
              type="tel"
              value={nationalPhoneDraft}
              onChange={(e) => setNationalPhoneDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              onBlur={handleBlur}
              disabled={isSaving}
              className="inline-input inline-phone-input"
              placeholder="Phone number"
              aria-label="Edit phone"
              data-testid={`inline-input-phone-${contact._id}`}
            />
          </div>
        )}

        {/* 3. Email Editor */}
        {field === 'email' && (
          <div className="inline-text-editor">
            <input
              ref={inputRef}
              type="email"
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              onBlur={handleBlur}
              disabled={isSaving}
              className="inline-input"
              placeholder="john@example.com"
              aria-label="Edit email"
              data-testid={`inline-input-email-${contact._id}`}
            />
          </div>
        )}

        {/* 4. Stage Editor */}
        {field === 'stage' && (
          <div className="inline-select-editor">
            <select
              ref={selectRef}
              value={stageDraft}
              onChange={(e) => {
                const next = e.target.value as ContactStage;
                setStageDraft(next);
                onSave('stage', next);
              }}
              onKeyDown={handleKeyDown}
              onBlur={handleBlur}
              disabled={isSaving}
              className={`inline-select stage-${stageDraft.toLowerCase()}`}
              aria-label="Edit stage"
              data-testid={`inline-select-stage-${contact._id}`}
            >
              <option value="NEW_LEAD">New Lead</option>
              <option value="LEAD">Lead</option>
              <option value="CONTACTED">Contacted</option>
              <option value="DEMO">Demo</option>
              <option value="CLIENT">Client</option>
              <option value="NOT_INTERESTED">Not Interested</option>
            </select>
          </div>
        )}

        {/* 5. Assigned To Editor */}
        {field === 'assignedAgentId' && (
          <div className="inline-select-editor">
            <select
              ref={selectRef}
              value={agentDraft}
              onChange={(e) => {
                const next = e.target.value;
                setAgentDraft(next);
                onSave('assignedAgentId', next || null);
              }}
              onKeyDown={handleKeyDown}
              onBlur={handleBlur}
              disabled={isSaving}
              className="inline-select"
              aria-label="Edit assigned agent"
              data-testid={`inline-select-assigned-${contact._id}`}
            >
              <option value="">Unassigned</option>
              {agents.map((ag) => (
                <option key={ag._id} value={ag._id}>
                  {ag.displayName || ag.name || ag.email}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 6. Tags Editor */}
        {field === 'tags' && (
          <div className="inline-tags-editor" tabIndex={0} onKeyDown={handleKeyDown}>
            <div className="inline-tags-chips">
              {tagsDraft.map((tag) => (
                <span key={tag} className="inline-tag-chip">
                  {tag}
                  <button
                    type="button"
                    className="btn-inline-remove-tag"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveTag(tag);
                    }}
                    title={`Remove ${tag}`}
                    aria-label={`Remove tag ${tag}`}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>

            <div className="inline-tag-input-row">
              <input
                ref={inputRef}
                type="text"
                placeholder="Type tag & Enter..."
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (newTagInput.trim()) {
                      handleAddTag(newTagInput);
                    } else {
                      handleCommit();
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancel();
                  }
                }}
                disabled={isSaving}
                className="inline-tag-input"
                data-testid={`inline-input-tags-${contact._id}`}
              />

              {/* Tag Quick Selector from existing tags */}
              {existingTags.length > 0 && (
                <select
                  className="inline-tag-quick-select"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) {
                      handleAddTag(e.target.value);
                    }
                  }}
                  title="Add existing tag"
                  aria-label="Select existing tag"
                >
                  <option value="">+ Tag</option>
                  {existingTags
                    .filter((et) => !tagsDraft.includes(et.name.toLowerCase()))
                    .map((et) => (
                      <option key={et.name} value={et.name}>
                        {et.name}
                      </option>
                    ))}
                </select>
              )}

              <button
                type="button"
                className="btn-inline-action btn-inline-save"
                onClick={handleCommit}
                title="Save tags (Enter)"
                disabled={isSaving}
                data-testid={`btn-save-tags-${contact._id}`}
              >
                <Check size={13} />
              </button>
              <button
                type="button"
                className="btn-inline-action btn-inline-cancel"
                onClick={onCancel}
                title="Cancel (Esc)"
                disabled={isSaving}
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {/* 7. Custom Fields / Expected Business */}
        {field !== 'name' &&
          field !== 'phone' &&
          field !== 'email' &&
          field !== 'stage' &&
          field !== 'assignedAgentId' &&
          field !== 'tags' && (
            <div className="inline-text-editor">
              <input
                ref={inputRef}
                type={field === 'expectedBusiness' ? 'number' : 'text'}
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                onBlur={handleBlur}
                disabled={isSaving}
                className="inline-input"
                placeholder={`Edit ${field}...`}
                aria-label={`Edit ${field}`}
                data-testid={`inline-input-${field}-${contact._id}`}
              />
            </div>
          )}

        {/* Validation Error Message */}
        {validationError && (
          <div className="inline-editor-error-tooltip" role="alert">
            {validationError}
          </div>
        )}
      </div>
    </td>
  );
};

export default InlineCellEditor;
