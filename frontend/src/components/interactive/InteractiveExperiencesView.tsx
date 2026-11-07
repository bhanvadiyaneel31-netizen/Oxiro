import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api/client';
import type {
  InteractiveExperience,
  InteractiveButton,
  InteractiveButtonAction,
  InteractiveActionType,
  Template,
} from '../../types';
import {
  Sparkles,
  Plus,
  Play,
  Trash2,
  Edit3,
  X,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Send,
  MessageSquare,
} from 'lucide-react';
import './InteractiveExperiencesView.css';

export const InteractiveExperiencesView: React.FC = () => {
  const [experiences, setExperiences] = useState<InteractiveExperience[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Editor Modal State
  const [isEditorOpen, setIsEditorOpen] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  // Test Send Modal State
  const [isTestSendOpen, setIsTestSendOpen] = useState<boolean>(false);
  const [testSendExpId, setTestSendExpId] = useState<string | null>(null);
  const [testPhoneNumber, setTestPhoneNumber] = useState<string>('');
  const [testSending, setTestSending] = useState<boolean>(false);
  const [testSendResult, setTestSendResult] = useState<string | null>(null);

  // Form Fields
  const [formName, setFormName] = useState<string>('');
  const [formDescription, setFormDescription] = useState<string>('');
  const [formEnabled, setFormEnabled] = useState<boolean>(true);
  const [formKeywords, setFormKeywords] = useState<string>('start, menu, help, hi');
  const [formHeader, setFormHeader] = useState<string>('');
  const [formBody, setFormBody] = useState<string>('');
  const [formFooter, setFormFooter] = useState<string>('');
  const [formButtons, setFormButtons] = useState<InteractiveButton[]>([]);
  const [formActions, setFormActions] = useState<InteractiveButtonAction[]>([]);
  const [fallbackText, setFallbackText] = useState<string>(
    'Thank you for contacting us. Please choose one of the options above or reply to talk to our team.'
  );

  const fetchExperiences = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [expRes, tmplRes] = await Promise.all([
        api.interactiveExperiences.list(),
        api.templates.listTemplates().catch(() => ({ success: true, templates: [] })),
      ]);
      if (expRes.success) {
        setExperiences(expRes.experiences || []);
      }
      if (tmplRes.success && Array.isArray((tmplRes as any).templates)) {
        setTemplates((tmplRes as any).templates);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load interactive experiences');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchExperiences();
  }, [fetchExperiences]);

  // Load Jasper's Market Starter Preset
  const handleLoadPreset = async () => {
    try {
      setLoading(true);
      setError(null);
      let presetData: any = null;
      try {
        const res = await api.interactiveExperiences.getPreset();
        if (res.success && res.preset) {
          presetData = res.preset;
        }
      } catch {
        // Fallback to standard Jasper's Market definition if endpoint is unreachable
      }

      if (!presetData) {
        presetData = {
          name: "Jasper's Market Experience",
          description: "Interactive customer welcome journey inspired by Meta's Jasper's Market sample.",
          triggerKeywords: ['start', 'menu', 'help', 'hi', 'hello', 'market'],
          welcomeMessage: {
            headerText: "Welcome to Jasper's Market!",
            bodyText: "Welcome to Jasper's Market! What can we help you with today?",
            footerText: 'Select an option below:',
            buttons: [
              { id: 'reply-interactive-with-media', title: 'Shop online' },
              { id: 'reply-media-card-carousel', title: 'Get recipe ideas' },
              { id: 'reply-offer', title: 'Current promo' },
            ],
          },
          buttonActions: [
            {
              buttonId: 'reply-interactive-with-media',
              actionType: 'TEMPLATE',
              templateName: 'grocery_delivery_utility',
              templateLanguage: 'en_US',
              templateHeaderImage: {
                mediaUrl:
                  'https://scontent.xx.fbcdn.net/mci_ab/uap/asset_manager/id/?ab_b=e&ab_page=AssetManagerID&ab_entry=1530053877871776',
              },
            },
            {
              buttonId: 'reply-media-card-carousel',
              actionType: 'TEMPLATE',
              templateName: 'recipe_media_carousel',
              templateLanguage: 'en_US',
              templateCarouselCards: [
                {
                  cardIndex: 0,
                  headerImage: {
                    mediaUrl:
                      'https://scontent.xx.fbcdn.net/mci_ab/uap/asset_manager/id/?ab_b=e&ab_page=AssetManagerID&ab_entry=1389202275965231',
                  },
                },
                {
                  cardIndex: 1,
                  headerImage: {
                    mediaUrl:
                      'https://scontent.xx.fbcdn.net/mci_ab/uap/asset_manager/id/?ab_b=e&ab_page=AssetManagerID&ab_entry=3255815791260974',
                  },
                },
              ],
            },
            {
              buttonId: 'reply-offer',
              actionType: 'TEMPLATE',
              templateName: 'strawberries_limited_offer',
              templateLanguage: 'en_US',
              templateHeaderImage: {
                mediaUrl:
                  'https://scontent.xx.fbcdn.net/mci_ab/uap/asset_manager/id/?ab_b=e&ab_page=AssetManagerID&ab_entry=1393969325614091',
              },
              templateCouponCode: 'BERRIES20',
              templateLimitedTimeOffer: {
                expirationHours: 48,
              },
            },
          ],
          fallbackAction: {
            enabled: true,
            actionType: 'TEXT',
            textMessage: "Welcome to Jasper's Market! What can we help you with today?",
          },
        };
      }

      setEditingId(null);
      setFormName(presetData.name || '');
      setFormDescription(presetData.description || '');
      setFormEnabled(true);
      setFormKeywords(Array.isArray(presetData.triggerKeywords) ? presetData.triggerKeywords.join(', ') : '');
      setFormHeader(presetData.welcomeMessage?.headerText || '');
      setFormBody(presetData.welcomeMessage?.bodyText || '');
      setFormFooter(presetData.welcomeMessage?.footerText || '');
      setFormButtons(presetData.welcomeMessage?.buttons || []);

      // Auto-match template IDs from available synced templates
      const syncedActions = (presetData.buttonActions || []).map((action: any) => {
        if (action.actionType === 'TEMPLATE' && action.templateName) {
          const matched = templates.find((t) => t.name === action.templateName);
          if (matched) {
            return { ...action, templateId: matched._id, templateName: matched.name };
          }
        }
        return action;
      });
      setFormActions(syncedActions);
      setFallbackText(presetData.fallbackAction?.textMessage || '');
      setIsEditorOpen(true);
    } catch (err: any) {
      setError('Failed to load preset: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleOpenCreate = () => {
    setEditingId(null);
    setFormName('');
    setFormDescription('');
    setFormEnabled(true);
    setFormKeywords('start, menu, help, hi');
    setFormHeader('');
    setFormBody('Welcome to our store! How can we assist you today?');
    setFormFooter('Select an option below:');
    const defaultButtons: InteractiveButton[] = [
      { id: 'option_1', title: 'Browse Catalog' },
      { id: 'option_2', title: 'Special Offers' },
    ];
    setFormButtons(defaultButtons);
    setFormActions([
      { buttonId: 'option_1', actionType: 'TEXT', textMessage: 'Explore our catalog online at https://example.com' },
      { buttonId: 'option_2', actionType: 'TEXT', textMessage: 'Use promo code SAVE10 for 10% off your order today!' },
    ]);
    setFallbackText('Please choose one of the options above or reply to talk to our team.');
    setIsEditorOpen(true);
  };

  const handleOpenEdit = (exp: InteractiveExperience) => {
    setEditingId(exp._id);
    setFormName(exp.name);
    setFormDescription(exp.description || '');
    setFormEnabled(exp.enabled);
    setFormKeywords((exp.triggerKeywords || []).join(', '));
    setFormHeader(exp.welcomeMessage.headerText || '');
    setFormBody(exp.welcomeMessage.bodyText);
    setFormFooter(exp.welcomeMessage.footerText || '');
    setFormButtons(exp.welcomeMessage.buttons || []);
    setFormActions(exp.buttonActions || []);
    setFallbackText(exp.fallbackAction?.textMessage || '');
    setIsEditorOpen(true);
  };

  const handleToggle = async (id: string) => {
    try {
      const res = await api.interactiveExperiences.toggle(id);
      if (res.success && res.experience) {
        setExperiences((prev) =>
          prev.map((e) => (e._id === id ? { ...e, enabled: res.experience.enabled } : e))
        );
      }
    } catch (err: any) {
      setError('Failed to toggle experience: ' + err.message);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Are you sure you want to delete this interactive experience?')) {
      return;
    }
    try {
      const res = await api.interactiveExperiences.delete(id);
      if (res.success) {
        setExperiences((prev) => prev.filter((e) => e._id !== id));
      }
    } catch (err: any) {
      setError('Failed to delete experience: ' + err.message);
    }
  };

  // Button management inside editor
  const handleAddButton = () => {
    if (formButtons.length >= 3) return;
    const nextIdx = formButtons.length + 1;
    const newId = `button_${Date.now()}`;
    const newBtn: InteractiveButton = { id: newId, title: `Option ${nextIdx}` };
    const newAction: InteractiveButtonAction = {
      buttonId: newId,
      actionType: 'TEXT',
      textMessage: `Information for Option ${nextIdx}`,
    };
    setFormButtons([...formButtons, newBtn]);
    setFormActions([...formActions, newAction]);
  };

  const handleRemoveButton = (idx: number) => {
    const btnToRemove = formButtons[idx];
    setFormButtons(formButtons.filter((_, i) => i !== idx));
    setFormActions(formActions.filter((a) => a.buttonId !== btnToRemove.id));
  };

  const handleUpdateButton = (idx: number, field: keyof InteractiveButton, value: string) => {
    const updated = [...formButtons];
    updated[idx] = { ...updated[idx], [field]: value };
    setFormButtons(updated);
  };

  const handleUpdateAction = (buttonId: string, updates: Partial<InteractiveButtonAction>) => {
    setFormActions((prev) =>
      prev.map((a) => (a.buttonId === buttonId ? { ...a, ...updates } : a))
    );
  };

  const handleSaveExperience = async () => {
    try {
      setSaving(true);
      setError(null);

      if (!formName.trim()) {
        setError('Experience name is required');
        setSaving(false);
        return;
      }

      if (!formBody.trim()) {
        setError('Welcome message body text is required');
        setSaving(false);
        return;
      }

      if (formButtons.length === 0) {
        setError('At least one button is required');
        setSaving(false);
        return;
      }

      // Check button titles and action compatibility
      for (const btn of formButtons) {
        if (!btn.title.trim()) {
          setError(`Button title for "${btn.id}" cannot be empty`);
          setSaving(false);
          return;
        }
        if (btn.title.length > 20) {
          setError(`Button title "${btn.title}" exceeds maximum length of 20 characters`);
          setSaving(false);
          return;
        }

        const action = formActions.find((a) => a.buttonId === btn.id);
        if (action?.actionType === 'TEMPLATE') {
          if (!action.templateId && !action.templateName) {
            setError(`Button "${btn.title}" requires an approved template to be selected`);
            setSaving(false);
            return;
          }
          const matchedTmpl = templates.find(
            (t) => (action.templateId && t._id === action.templateId) || (action.templateName && t.name === action.templateName)
          );
          if (!matchedTmpl) {
            setError(
              `Button "${btn.title}" requires template "${action.templateName || 'selected'}", which is not found in your synced templates. Please sync it in Template Management first.`
            );
            setSaving(false);
            return;
          }
          if (matchedTmpl.status !== 'APPROVED') {
            setError(
              `Button "${btn.title}" uses template "${matchedTmpl.name}" with status ${matchedTmpl.status}. Only APPROVED templates can be deployed.`
            );
            setSaving(false);
            return;
          }
        }
      }

      const payload = {
        name: formName.trim(),
        description: formDescription.trim(),
        enabled: formEnabled,
        triggerKeywords: formKeywords
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean),
        welcomeMessage: {
          headerText: formHeader.trim() || undefined,
          bodyText: formBody.trim(),
          footerText: formFooter.trim() || undefined,
          buttons: formButtons,
        },
        buttonActions: formActions,
        fallbackAction: {
          enabled: true,
          actionType: 'TEXT' as const,
          textMessage: fallbackText.trim(),
        },
      };

      if (editingId) {
        const res = await api.interactiveExperiences.update(editingId, payload);
        if (res.success) {
          setSuccessMessage('Interactive experience updated successfully!');
          setIsEditorOpen(false);
          await fetchExperiences();
        }
      } else {
        const res = await api.interactiveExperiences.create(payload);
        if (res.success) {
          setSuccessMessage('Interactive experience created successfully!');
          setIsEditorOpen(false);
          await fetchExperiences();
        }
      }
    } catch (err: any) {
      setError(err.message || 'Failed to save experience');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenTestSend = (expId: string) => {
    setTestSendExpId(expId);
    setTestPhoneNumber('');
    setTestSendResult(null);
    setIsTestSendOpen(true);
  };

  const handleExecuteTestSend = async () => {
    if (!testSendExpId || !testPhoneNumber.trim()) return;
    try {
      setTestSending(true);
      setTestSendResult(null);
      const res = await api.interactiveExperiences.testSend(testSendExpId, testPhoneNumber.trim());
      if (res.success) {
        setTestSendResult('✅ Message successfully dispatched to WhatsApp provider!');
      }
    } catch (err: any) {
      setTestSendResult('❌ Dispatch error: ' + (err.message || 'Failed to send test message'));
    } finally {
      setTestSending(false);
    }
  };

  return (
    <div className="interactive-experiences-container" data-testid="interactive-experiences-view">
      {/* Header */}
      <div className="experiences-header">
        <div className="experiences-title-area">
          <div className="experiences-title-row">
            <h1 className="experiences-title">Interactive WhatsApp Experiences</h1>
            <span className="jaspers-badge">
              <Sparkles size={12} />
              Jasper's Market Flow
            </span>
          </div>
          <p className="experiences-subtitle">
            Configure multi-action customer journeys with interactive WhatsApp quick-reply buttons and approved templates.
          </p>
        </div>

        <div className="experiences-actions">
          <button
            type="button"
            className="btn-secondary-preset"
            onClick={handleLoadPreset}
            data-testid="load-preset-btn"
          >
            <Sparkles size={16} />
            Load Jasper's Market Starter
          </button>
          <button
            type="button"
            className="btn-primary-create"
            onClick={handleOpenCreate}
            data-testid="create-experience-btn"
          >
            <Plus size={16} />
            Create Experience
          </button>
        </div>
      </div>

      {/* Notifications */}
      {error && (
        <div
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            borderRadius: '0.5rem',
            padding: '0.75rem 1rem',
            color: '#ef4444',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <AlertCircle size={16} />
            <span style={{ fontSize: '0.875rem' }}>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {successMessage && (
        <div
          style={{
            backgroundColor: 'rgba(16, 185, 129, 0.1)',
            border: '1px solid rgba(16, 185, 129, 0.3)',
            borderRadius: '0.5rem',
            padding: '0.75rem 1rem',
            color: '#10b981',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <CheckCircle2 size={16} />
            <span style={{ fontSize: '0.875rem' }}>{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            style={{ background: 'none', border: 'none', color: '#10b981', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Experiences Grid */}
      {loading ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '3rem' }}>
          <Loader2 size={28} className="animate-spin" style={{ color: '#10b981' }} />
        </div>
      ) : experiences.length === 0 ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '4rem 2rem',
            backgroundColor: 'var(--bg-secondary, #1e293b)',
            borderRadius: '0.75rem',
            border: '1px dashed var(--border-color, #334155)',
            textAlign: 'center',
            gap: '1rem',
          }}
          data-testid="empty-experiences-state"
        >
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: '50%',
              backgroundColor: 'rgba(16, 185, 129, 0.1)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#10b981',
            }}
          >
            <MessageSquare size={28} />
          </div>
          <div>
            <h3 style={{ margin: '0 0 0.25rem 0', fontSize: '1.15rem' }}>No Interactive Experiences Configured</h3>
            <p style={{ margin: 0, color: 'var(--text-secondary, #94a3b8)', fontSize: '0.875rem', maxWidth: 450 }}>
              Build automated interactive journeys with WhatsApp reply buttons, inspired by Jasper's Market.
            </p>
          </div>
          <button
            type="button"
            className="btn-primary-create"
            onClick={handleLoadPreset}
            style={{ marginTop: '0.5rem' }}
          >
            <Sparkles size={16} />
            Load Jasper's Market Starter
          </button>
        </div>
      ) : (
        <div className="experiences-grid">
          {experiences.map((exp) => (
            <div key={exp._id} className="experience-card" data-testid={`experience-card-${exp._id}`}>
              <div>
                <div className="card-top">
                  <div className="card-title-group">
                    <h3 className="card-title">{exp.name}</h3>
                    {exp.description && <p className="card-desc">{exp.description}</p>}
                  </div>
                  <span className={`status-pill ${exp.enabled ? 'active' : 'disabled'}`}>
                    {exp.enabled ? 'Active' : 'Disabled'}
                  </span>
                </div>

                <div className="card-preview-body" style={{ marginTop: '1rem' }}>
                  {exp.welcomeMessage?.headerText && (
                    <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#10b981', marginBottom: '0.25rem' }}>
                      {exp.welcomeMessage.headerText}
                    </div>
                  )}
                  <p className="card-preview-text">{exp.welcomeMessage?.bodyText}</p>
                  <div className="card-buttons-preview">
                    {(exp.welcomeMessage?.buttons || (exp as any).buttons || []).map((btn: any) => {
                      const action = (exp.buttonActions || []).find((a) => a.buttonId === btn.id);
                      return (
                        <div key={btn.id} className="card-button-tag">
                          <span>{btn.title}</span>
                          <span className="card-button-action-badge">{action?.actionType || 'TEXT'}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div>
                <div className="card-meta-row">
                  <span>Triggers: {(exp.triggerKeywords || []).slice(0, 3).join(', ')}</span>
                  <span>Executions: {exp.executionCount || 0}</span>
                </div>

                <div className="card-footer-actions" style={{ marginTop: '0.75rem' }}>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Test Send to WhatsApp Phone"
                    onClick={() => handleOpenTestSend(exp._id)}
                    data-testid={`test-send-${exp._id}`}
                  >
                    <Send size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title={exp.enabled ? 'Disable Experience' : 'Enable Experience'}
                    onClick={() => handleToggle(exp._id)}
                    data-testid={`toggle-exp-${exp._id}`}
                  >
                    <Play size={15} style={{ color: exp.enabled ? '#10b981' : '#94a3b8' }} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Edit Experience"
                    onClick={() => handleOpenEdit(exp)}
                    data-testid={`edit-exp-${exp._id}`}
                  >
                    <Edit3 size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger"
                    title="Delete Experience"
                    onClick={() => handleDelete(exp._id)}
                    data-testid={`delete-exp-${exp._id}`}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Editor Modal */}
      {isEditorOpen && (
        <div className="modal-overlay" data-testid="experience-editor-modal">
          <div className="modal-dialog">
            <div className="modal-header">
              <h2>{editingId ? 'Edit Interactive Experience' : 'Create Interactive Experience'}</h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setIsEditorOpen(false)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="modal-body-split">
              {/* Form Controls */}
              <div className="editor-form-scroll">
                <div className="form-group">
                  <label htmlFor="exp-name">Experience Name *</label>
                  <input
                    id="exp-name"
                    type="text"
                    className="form-input"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="e.g. Jasper's Market Welcome Experience"
                    data-testid="exp-name-input"
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-desc">Description</label>
                  <input
                    id="exp-desc"
                    type="text"
                    className="form-input"
                    value={formDescription}
                    onChange={(e) => setFormDescription(e.target.value)}
                    placeholder="Brief internal note regarding this journey"
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-keywords">Trigger Keywords (Comma-separated)</label>
                  <input
                    id="exp-keywords"
                    type="text"
                    className="form-input"
                    value={formKeywords}
                    onChange={(e) => setFormKeywords(e.target.value)}
                    placeholder="start, menu, help, hi, hello"
                  />
                </div>

                <div style={{ borderTop: '1px solid var(--border-color, #334155)', paddingTop: '1rem' }}>
                  <h4 style={{ margin: '0 0 0.75rem 0', fontSize: '0.95rem' }}>Welcome Message Content</h4>

                  <div className="form-group">
                    <label htmlFor="exp-header">Header Text (Optional, max 60 chars)</label>
                    <input
                      id="exp-header"
                      type="text"
                      className="form-input"
                      value={formHeader}
                      maxLength={60}
                      onChange={(e) => setFormHeader(e.target.value)}
                      placeholder="e.g. Welcome to Jasper's Market!"
                    />
                    <div className="char-counter">{formHeader.length} / 60</div>
                  </div>

                  <div className="form-group">
                    <label htmlFor="exp-body">Message Body * (Max 1024 chars)</label>
                    <textarea
                      id="exp-body"
                      className="form-textarea"
                      rows={4}
                      value={formBody}
                      maxLength={1024}
                      onChange={(e) => setFormBody(e.target.value)}
                      placeholder="Welcome to our business! How can we assist you today?"
                      data-testid="exp-body-input"
                    />
                    <div className="char-counter">{formBody.length} / 1024</div>
                  </div>

                  <div className="form-group">
                    <label htmlFor="exp-footer">Footer Text (Optional, max 60 chars)</label>
                    <input
                      id="exp-footer"
                      type="text"
                      className="form-input"
                      value={formFooter}
                      maxLength={60}
                      onChange={(e) => setFormFooter(e.target.value)}
                      placeholder="e.g. Tap an option below:"
                    />
                    <div className="char-counter">{formFooter.length} / 60</div>
                  </div>
                </div>

                {/* Quick Reply Buttons Configuration */}
                <div style={{ borderTop: '1px solid var(--border-color, #334155)', paddingTop: '1rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                    <div>
                      <h4 style={{ margin: 0, fontSize: '0.95rem' }}>Quick-Reply Buttons ({formButtons.length}/3)</h4>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary, #94a3b8)' }}>
                        Up to 3 buttons supported by Meta WhatsApp Cloud API
                      </span>
                    </div>
                    {formButtons.length < 3 && (
                      <button
                        type="button"
                        className="btn-secondary-preset"
                        onClick={handleAddButton}
                        style={{ padding: '0.35rem 0.75rem', fontSize: '0.78rem' }}
                        data-testid="add-button-btn"
                      >
                        <Plus size={14} /> Add Button
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {formButtons.map((btn, idx) => {
                      const action = formActions.find((a) => a.buttonId === btn.id) || {
                        buttonId: btn.id,
                        actionType: 'TEXT' as InteractiveActionType,
                      };

                      return (
                        <div key={btn.id} className="button-config-card" data-testid={`btn-card-${idx}`}>
                          <div className="button-config-header">
                            <span>Button #{idx + 1}</span>
                            <button
                              type="button"
                              className="icon-btn danger"
                              onClick={() => handleRemoveButton(idx)}
                              title="Remove button"
                            >
                              <X size={14} />
                            </button>
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                            <div className="form-group">
                              <label>Button Label * (max 20 chars)</label>
                              <input
                                type="text"
                                className="form-input"
                                value={btn.title}
                                maxLength={20}
                                onChange={(e) => handleUpdateButton(idx, 'title', e.target.value)}
                                placeholder="Button Title"
                                data-testid={`btn-title-${idx}`}
                              />
                              <div className="char-counter">{btn.title.length} / 20</div>
                            </div>

                            <div className="form-group">
                              <label>Action Type</label>
                              <select
                                className="form-select"
                                value={action.actionType}
                                onChange={(e) =>
                                  handleUpdateAction(btn.id, {
                                    actionType: e.target.value as InteractiveActionType,
                                  })
                                }
                                data-testid={`btn-action-type-${idx}`}
                              >
                                <option value="TEXT">Text Reply</option>
                                <option value="TEMPLATE">Approved Template</option>
                                <option value="HUMAN_HANDOFF">Human Handoff (Team Inbox)</option>
                                <option value="FOLLOW_UP">Schedule Follow-up</option>
                              </select>
                            </div>
                          </div>

                          {/* Action Sub-forms */}
                          {action.actionType === 'TEXT' && (
                            <div className="form-group">
                              <label>Response Text Message</label>
                              <textarea
                                className="form-textarea"
                                rows={2}
                                value={action.textMessage || ''}
                                onChange={(e) =>
                                  handleUpdateAction(btn.id, { textMessage: e.target.value })
                                }
                                placeholder="Response sent when customer selects this button (requires active 24h window)"
                              />
                            </div>
                          )}

                          {action.actionType === 'TEMPLATE' && (
                            <div className="form-group">
                              <label>WhatsApp Template</label>
                              <select
                                className="form-select"
                                value={action.templateId || ''}
                                onChange={(e) => {
                                  const selectedTmpl = templates.find((t) => t._id === e.target.value);
                                  handleUpdateAction(btn.id, {
                                    templateId: e.target.value,
                                    templateName: selectedTmpl?.name,
                                  });
                                }}
                                data-testid={`btn-template-select-${idx}`}
                              >
                                <option value="">Select an approved template...</option>
                                {templates.map((tmpl) => (
                                  <option key={tmpl._id} value={tmpl._id}>
                                    {tmpl.name} ({tmpl.status})
                                  </option>
                                ))}
                              </select>

                              {/* Template Resolution and Configuration */}
                              {(() => {
                                const selectedTmpl = templates.find(
                                  (t) => (action.templateId && t._id === action.templateId) || (action.templateName && t.name === action.templateName)
                                );
                                const isApproved = selectedTmpl?.status === 'APPROVED';
                                const carouselComp = (selectedTmpl?.components || []).find((c: any) => c.type === 'CAROUSEL');
                                const cards = carouselComp && Array.isArray(carouselComp.cards) ? carouselComp.cards : [];
                                const headerComp = (selectedTmpl?.components || []).find((c: any) => c.type === 'HEADER' && c.format === 'IMAGE');
                                const offerComp = (selectedTmpl?.components || []).find((c: any) => c.type === 'LIMITED_TIME_OFFER');
                                const hasHeaderImage = !!headerComp || !!action.templateHeaderImage;
                                const hasOffer = !!offerComp || !!action.templateCouponCode || !!action.templateLimitedTimeOffer;

                                return (
                                  <div style={{ marginTop: '0.35rem' }}>
                                    {selectedTmpl ? (
                                      <div
                                        style={{
                                          display: 'flex',
                                          alignItems: 'center',
                                          gap: '0.5rem',
                                          fontSize: '0.75rem',
                                          color: isApproved ? '#10b981' : '#eab308',
                                        }}
                                      >
                                        <span
                                          className={`template-status-pill ${
                                            isApproved ? 'approved' : 'pending'
                                          }`}
                                        >
                                          {selectedTmpl.status}
                                        </span>
                                        {carouselComp && (
                                          <span
                                            style={{
                                              background: '#3b82f6',
                                              color: '#ffffff',
                                              padding: '2px 6px',
                                              borderRadius: '4px',
                                              fontSize: '0.7rem',
                                              fontWeight: 600,
                                            }}
                                            data-testid={`carousel-badge-${idx}`}
                                          >
                                            CAROUSEL ({cards.length} Cards)
                                          </span>
                                        )}
                                        {hasOffer && (
                                          <span
                                            style={{
                                              background: '#d97706',
                                              color: '#ffffff',
                                              padding: '2px 6px',
                                              borderRadius: '4px',
                                              fontSize: '0.7rem',
                                              fontWeight: 600,
                                            }}
                                            data-testid={`offer-badge-${idx}`}
                                          >
                                            OFFER
                                          </span>
                                        )}
                                        {!isApproved && (
                                          <span>⚠️ Only APPROVED templates can be delivered to customers.</span>
                                        )}
                                      </div>
                                    ) : action.templateName ? (
                                      <div
                                        style={{
                                          background: 'rgba(239, 68, 68, 0.1)',
                                          border: '1px solid rgba(239, 68, 68, 0.3)',
                                          borderRadius: '4px',
                                          padding: '0.4rem 0.6rem',
                                          fontSize: '0.75rem',
                                          color: '#ef4444',
                                        }}
                                        data-testid={`missing-template-warning-${idx}`}
                                      >
                                        ⚠️ Required template <strong>"{action.templateName}"</strong> is not yet synced in your Template Manager.
                                      </div>
                                    ) : null}

                                    {/* Header Image Config */}
                                    {hasHeaderImage && (
                                      <div
                                        style={{
                                          marginTop: '0.5rem',
                                          background: 'rgba(15, 23, 42, 0.6)',
                                          padding: '0.5rem',
                                          borderRadius: '6px',
                                          border: '1px solid #334155',
                                        }}
                                        data-testid={`header-image-config-${idx}`}
                                      >
                                        <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.2rem' }}>
                                          Header Image (URL or Meta Media ID)
                                        </label>
                                        <input
                                          type="text"
                                          className="form-input"
                                          placeholder="https://... or Meta Media ID"
                                          value={
                                            action.templateHeaderImage?.mediaUrl ||
                                            action.templateHeaderImage?.link ||
                                            action.templateHeaderImage?.mediaId ||
                                            action.templateHeaderImage?.id ||
                                            ''
                                          }
                                          onChange={(e) => {
                                            const val = e.target.value.trim();
                                            const isUrl = val.startsWith('http://') || val.startsWith('https://');
                                            handleUpdateAction(btn.id, {
                                              templateHeaderImage: val ? (isUrl ? { mediaUrl: val, link: val } : { mediaId: val, id: val }) : undefined,
                                            });
                                          }}
                                          data-testid={`header-image-input-${idx}`}
                                        />
                                      </div>
                                    )}

                                    {/* Limited Time Offer Config */}
                                    {hasOffer && (
                                      <div
                                        style={{
                                          marginTop: '0.5rem',
                                          background: 'rgba(15, 23, 42, 0.6)',
                                          padding: '0.5rem',
                                          borderRadius: '6px',
                                          border: '1px solid #334155',
                                          display: 'flex',
                                          gap: '0.5rem',
                                        }}
                                        data-testid={`offer-config-${idx}`}
                                      >
                                        <div style={{ flex: 1 }}>
                                          <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.2rem' }}>
                                            Coupon Code
                                          </label>
                                          <input
                                            type="text"
                                            className="form-input"
                                            placeholder="e.g. BERRIES20"
                                            value={action.templateCouponCode || ''}
                                            onChange={(e) => handleUpdateAction(btn.id, { templateCouponCode: e.target.value.trim() })}
                                            data-testid={`coupon-code-input-${idx}`}
                                          />
                                        </div>
                                        <div style={{ width: '130px' }}>
                                          <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.2rem' }}>
                                            Expires In (Hours)
                                          </label>
                                          <input
                                            type="number"
                                            className="form-input"
                                            min={1}
                                            max={168}
                                            value={action.templateLimitedTimeOffer?.expirationHours || 48}
                                            onChange={(e) =>
                                              handleUpdateAction(btn.id, {
                                                templateLimitedTimeOffer: { expirationHours: parseInt(e.target.value, 10) || 48 },
                                              })
                                            }
                                            data-testid={`offer-hours-input-${idx}`}
                                          />
                                        </div>
                                      </div>
                                    )}

                                    {/* Carousel Cards Config */}
                                    {carouselComp && (
                                      <div
                                        style={{
                                          marginTop: '0.5rem',
                                          background: 'rgba(15, 23, 42, 0.6)',
                                          padding: '0.5rem',
                                          borderRadius: '6px',
                                          border: '1px solid #334155',
                                        }}
                                        data-testid={`carousel-cards-config-${idx}`}
                                      >
                                        <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.35rem' }}>
                                          Carousel Image Cards ({cards.length} cards required)
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                          {cards.map((_card: any, cIdx: number) => {
                                            const currentCardConfig = (action.templateCarouselCards || [])[cIdx] || { cardIndex: cIdx };
                                            return (
                                              <div key={cIdx} style={{ fontSize: '0.75rem' }} data-testid={`carousel-card-row-${idx}-${cIdx}`}>
                                                <label style={{ display: 'block', color: '#94a3b8', marginBottom: '0.15rem' }}>
                                                  Card #{cIdx + 1} Image URL or Media ID *
                                                </label>
                                                <input
                                                  type="text"
                                                  className="form-input"
                                                  placeholder="https://... or Meta Media ID"
                                                  value={
                                                    currentCardConfig.headerImage?.mediaUrl ||
                                                    currentCardConfig.headerImage?.link ||
                                                    currentCardConfig.headerImage?.mediaId ||
                                                    currentCardConfig.headerImage?.id ||
                                                    ''
                                                  }
                                                  onChange={(e) => {
                                                    const val = e.target.value;
                                                    const updatedCards = [...(action.templateCarouselCards || [])];
                                                    for (let k = 0; k < cards.length; k++) {
                                                      if (!updatedCards[k]) {
                                                        updatedCards[k] = { cardIndex: k };
                                                      }
                                                    }
                                                    const isUrl = val.startsWith('http://') || val.startsWith('https://');
                                                    updatedCards[cIdx] = {
                                                      ...updatedCards[cIdx],
                                                      cardIndex: cIdx,
                                                      headerImage: isUrl ? { mediaUrl: val, link: val } : { mediaId: val, id: val },
                                                    };
                                                    handleUpdateAction(btn.id, { templateCarouselCards: updatedCards });
                                                  }}
                                                  data-testid={`carousel-card-image-input-${idx}-${cIdx}`}
                                                />
                                              </div>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}
                            </div>
                          )}

                          {action.actionType === 'HUMAN_HANDOFF' && (
                            <div className="form-group">
                              <label>Pause Bot Window (minutes)</label>
                              <input
                                type="number"
                                className="form-input"
                                min={5}
                                max={120}
                                value={action.handoffMinutes || 30}
                                onChange={(e) =>
                                  handleUpdateAction(btn.id, {
                                    handoffMinutes: parseInt(e.target.value, 10) || 30,
                                  })
                                }
                              />
                            </div>
                          )}

                          {action.actionType === 'FOLLOW_UP' && (
                            <div className="form-group">
                              <label>Follow-up Title</label>
                              <input
                                type="text"
                                className="form-input"
                                value={action.followUpTitle || ''}
                                onChange={(e) =>
                                  handleUpdateAction(btn.id, { followUpTitle: e.target.value })
                                }
                                placeholder="Follow up with customer"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Fallback Action */}
                <div style={{ borderTop: '1px solid var(--border-color, #334155)', paddingTop: '1rem' }}>
                  <h4 style={{ margin: '0 0 0.5rem 0', fontSize: '0.95rem' }}>Fallback Response</h4>
                  <p style={{ margin: '0 0 0.5rem 0', fontSize: '0.75rem', color: 'var(--text-secondary, #94a3b8)' }}>
                    Triggered when customer replies with an unrecognized option.
                  </p>
                  <textarea
                    className="form-textarea"
                    rows={2}
                    value={fallbackText}
                    onChange={(e) => setFallbackText(e.target.value)}
                    placeholder="Sorry, we didn't recognize that option..."
                  />
                </div>
              </div>

              {/* Real-time WhatsApp Phone Mockup */}
              <div className="phone-preview-panel">
                <div style={{ fontSize: '0.85rem', fontWeight: 600, color: '#94a3b8', marginBottom: '1rem' }}>
                  Live Interactive WhatsApp Preview
                </div>

                <div className="whatsapp-bubble-mockup" data-testid="whatsapp-bubble-mockup">
                  {formHeader && <div className="bubble-header">{formHeader}</div>}
                  <div className="bubble-body" data-testid="bubble-body">{formBody || 'Welcome message body...'}</div>
                  {formFooter && <div className="bubble-footer">{formFooter}</div>}

                  <div className="bubble-buttons-container" data-testid="bubble-buttons-container">
                    {formButtons.map((btn) => (
                      <button key={btn.id} type="button" className="bubble-reply-btn">
                        <MessageSquare size={13} />
                        {btn.title || 'Button Title'}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Carousel Cards Preview if any button triggers a carousel */}
                {formActions.map((act) => {
                  if (act.actionType !== 'TEMPLATE' || !act.templateId) return null;
                  const tmpl = templates.find((t) => t._id === act.templateId);
                  const carouselComp = (tmpl?.components || []).find((c: any) => c.type === 'CAROUSEL');
                  if (!carouselComp || !Array.isArray(carouselComp.cards)) return null;
                  const cards = carouselComp.cards;
                  return (
                    <div key={act.buttonId} style={{ marginTop: '0.75rem', width: '100%' }} data-testid={`carousel-preview-${act.buttonId}`}>
                      <div style={{ fontSize: '0.75rem', color: '#94a3b8', marginBottom: '0.25rem' }}>
                        Carousel Reply Preview ({tmpl?.name}):
                      </div>
                      <div style={{ display: 'flex', gap: '0.5rem', overflowX: 'auto', paddingBottom: '0.5rem' }}>
                        {cards.map((c: any, cIdx: number) => {
                          const cCfg = (act.templateCarouselCards || [])[cIdx];
                          const imgRef =
                            cCfg?.headerImage?.mediaUrl ||
                            cCfg?.headerImage?.link ||
                            cCfg?.headerImage?.mediaId ||
                            cCfg?.headerImage?.id;
                          const bodyComp = (c.components || []).find((x: any) => x.type === 'BODY');
                          return (
                            <div
                              key={cIdx}
                              style={{
                                minWidth: '120px',
                                maxWidth: '140px',
                                background: '#1e293b',
                                borderRadius: '6px',
                                border: '1px solid #334155',
                                padding: '0.35rem',
                                fontSize: '0.7rem',
                                flexShrink: 0,
                              }}
                              data-testid={`carousel-preview-card-${cIdx}`}
                            >
                              <div
                                style={{
                                  height: '50px',
                                  background: '#0f172a',
                                  borderRadius: '4px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  color: '#64748b',
                                  overflow: 'hidden',
                                }}
                              >
                                {imgRef ? (
                                  imgRef.startsWith('http') ? (
                                    <img
                                      src={imgRef}
                                      alt={`Card ${cIdx + 1}`}
                                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                    />
                                  ) : (
                                    <span>ID: {imgRef.substring(0, 8)}...</span>
                                  )
                                ) : (
                                  <span>Card #{cIdx + 1} Image</span>
                                )}
                              </div>
                              <div
                                style={{
                                  marginTop: '0.25rem',
                                  color: '#e2e8f0',
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                {bodyComp?.text || `Card ${cIdx + 1}`}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                <div className="preview-disclaimer">
                  <strong>Delivery Notice:</strong> A preview is not proof of successful WhatsApp delivery. Live delivery requires a verified phone number, active 24h customer window or approved template, and recipient consent.
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn-secondary-preset"
                onClick={() => setIsEditorOpen(false)}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary-create"
                onClick={handleSaveExperience}
                disabled={saving}
                data-testid="save-experience-btn"
              >
                {saving ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> Saving...
                  </>
                ) : (
                  'Save Experience'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Test Send Modal */}
      {isTestSendOpen && (
        <div className="modal-overlay" data-testid="test-send-modal">
          <div className="modal-dialog" style={{ maxWidth: 460 }}>
            <div className="modal-header">
              <h2>Test Send Experience</h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setIsTestSendOpen(false)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--text-secondary, #94a3b8)' }}>
                Dispatch this interactive welcome experience to your own phone number for testing.
              </p>

              <div className="form-group">
                <label htmlFor="test-phone">Recipient Phone Number (with Country Code) *</label>
                <input
                  id="test-phone"
                  type="text"
                  className="form-input"
                  value={testPhoneNumber}
                  onChange={(e) => setTestPhoneNumber(e.target.value)}
                  placeholder="+15551234567"
                  data-testid="test-phone-input"
                />
              </div>

              {testSendResult && (
                <div
                  style={{
                    fontSize: '0.82rem',
                    padding: '0.65rem',
                    borderRadius: '0.375rem',
                    backgroundColor: testSendResult.startsWith('✅')
                      ? 'rgba(16, 185, 129, 0.15)'
                      : 'rgba(239, 68, 68, 0.15)',
                    color: testSendResult.startsWith('✅') ? '#10b981' : '#ef4444',
                  }}
                >
                  {testSendResult}
                </div>
              )}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn-secondary-preset"
                onClick={() => setIsTestSendOpen(false)}
              >
                Close
              </button>
              <button
                type="button"
                className="btn-primary-create"
                onClick={handleExecuteTestSend}
                disabled={testSending || !testPhoneNumber.trim()}
                data-testid="confirm-test-send-btn"
              >
                {testSending ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> Sending...
                  </>
                ) : (
                  <>
                    <Send size={15} /> Send Test Message
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
