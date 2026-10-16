import React, { useState, useEffect } from 'react';
import type { Conversation, Customer360Profile } from '../../types';
import { api } from '../../api/client';
import { NotesPanel } from './NotesPanel';
import {
  ShieldAlert,
  ShieldCheck,
  Tag,
  Clock,
  ShoppingBag,
  Info,
} from 'lucide-react';
import './ContactDetails.css';

interface ContactDetailsProps {
  conversation: Conversation | null;
}

export const ContactDetails: React.FC<ContactDetailsProps> = ({ conversation }) => {
  const [profile360, setProfile360] = useState<Customer360Profile | null>(null);
  const [isLoadingProfile, setIsLoadingProfile] = useState(false);

  const contact = conversation?.contactId;
  const contactId = contact?._id;

  useEffect(() => {
    if (!contactId) {
      setProfile360(null);
      return;
    }

    setIsLoadingProfile(true);
    api.contacts
      .get360Profile(contactId)
      .then((res) => {
        if (res.success && res.data) {
          setProfile360(res.data);
        }
      })
      .catch(() => {
        // Fall back gracefully to conversation.contactId values
        setProfile360(null);
      })
      .finally(() => {
        setIsLoadingProfile(false);
      });
  }, [contactId]);

  if (!conversation || !contact) {
    return (
      <aside className="contact-details-sidebar" aria-label="Customer Details">
        <div style={{ padding: '2rem 1.5rem', textAlign: 'center', color: 'var(--text-muted)' }}>
          <Info size={28} style={{ margin: '0 auto 0.75rem', opacity: 0.5 }} />
          <p style={{ fontSize: '0.85rem' }}>Select a conversation to inspect customer compliance, 360 data, and team notes.</p>
        </div>
      </aside>
    );
  }

  const displayName = profile360?.contact?.name || contact.name || 'Customer';
  const displayPhone = profile360?.contact?.phone || contact.phone;
  const isOptedOut = profile360 ? profile360.compliance.optedOut : !!contact.optedOut;
  const tags = profile360?.contact?.tags || contact.tags || [];
  const stage = profile360?.contact?.stage || contact.stage || 'LEAD';

  return (
    <aside className="contact-details-sidebar" aria-label="Customer Details">
      <div className="details-header">
        <div className="details-avatar">
          {displayName.charAt(0).toUpperCase()}
        </div>
        <div className="details-name">{displayName}</div>
        <div className="details-phone">+{displayPhone}</div>
        {isLoadingProfile && <span className="badge badge-neutral" style={{ fontSize: '0.7rem' }}>Syncing 360...</span>}
      </div>

      {/* Compliance & WhatsApp Policy Card */}
      <div className="details-section">
        <div className="section-title">
          <ShieldCheck size={14} />
          <span>WhatsApp Compliance</span>
        </div>

        <div className="info-grid">
          <div className="info-row">
            <span className="info-label">Opt-In Status</span>
            {isOptedOut ? (
              <span className="badge badge-danger">
                <ShieldAlert size={12} /> Opted Out (STOP)
              </span>
            ) : (
              <span className="badge badge-success">
                <ShieldCheck size={12} /> Active / Opted In
              </span>
            )}
          </div>

          {profile360 && (
            <>
              <div className="info-row">
                <span className="info-label">Policy Status</span>
                <span className="info-value" style={{ fontSize: '0.8rem' }}>
                  {profile360.whatsapp.statusLabel || profile360.whatsapp.status}
                </span>
              </div>

              <div className="info-row">
                <span className="info-label">24h Service Window</span>
                {profile360.whatsapp.conversationWindowOpen ? (
                  <span className="badge badge-success">
                    <Clock size={12} /> Open
                  </span>
                ) : (
                  <span className="badge badge-warning">
                    <Clock size={12} /> Closed / Template Only
                  </span>
                )}
              </div>
            </>
          )}

          <div className="info-row">
            <span className="info-label">Lifecycle Stage</span>
            <span className="badge badge-neutral">{stage}</span>
          </div>
        </div>
      </div>

      {/* Customer Tags */}
      {tags.length > 0 && (
        <div className="details-section">
          <div className="section-title">
            <Tag size={14} />
            <span>Tags</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
            {tags.map((tag, idx) => (
              <span key={idx} className="badge badge-neutral" style={{ fontSize: '0.74rem' }}>
                #{tag}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Order & Lifetime Value Summary if available */}
      {profile360 && profile360.summary.totalOrders > 0 && (
        <div className="details-section">
          <div className="section-title">
            <ShoppingBag size={14} />
            <span>Order Metrics</span>
          </div>
          <div className="info-grid">
            <div className="info-row">
              <span className="info-label">Total Spend</span>
              <span className="info-value">{profile360.summary.totalSpentDisplay}</span>
            </div>
            <div className="info-row">
              <span className="info-label">Orders Completed</span>
              <span className="info-value">{profile360.summary.paidOrders} / {profile360.summary.totalOrders}</span>
            </div>
            {profile360.orders.latest && (
              <div className="info-row">
                <span className="info-label">Latest Order</span>
                <span className="info-value">#{profile360.orders.latest.orderNumber}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Internal Team Notes */}
      <NotesPanel conversationId={conversation._id} />
    </aside>
  );
};
