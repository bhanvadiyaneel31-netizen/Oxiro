import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MessageComposer } from '../components/inbox/MessageComposer';
import { MessageBubble } from '../components/inbox/MessageBubble';
import type { Conversation, Message } from '../types';

// Mock AuthContext
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'agent_alice', displayName: 'Alice Agent', email: 'alice@oxiro.io', role: 'AGENT' },
  }),
}));

// Mock API client
vi.mock('../api/client', () => ({
  api: {
    inbox: {
      getEligibleTemplates: vi.fn().mockResolvedValue({ success: true, templates: [] }),
      sendMessage: vi.fn(),
      sendMedia: vi.fn(),
      listCannedResponses: vi.fn().mockResolvedValue({ success: true, responses: [] }),
    },
  },
}));

// Mock URL.createObjectURL and URL.revokeObjectURL
if (typeof URL.createObjectURL === 'undefined') {
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:http://localhost/mock-blob-url'),
  });
}
if (typeof URL.revokeObjectURL === 'undefined') {
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
  });
}

describe('Chats Package 5: Frontend Media Attachments & Rendering', () => {
  const activeConversation: Conversation = {
    _id: 'conv_open_1',
    tenantId: 'tenant_1',
    contactId: {
      _id: 'contact_1',
      phone: '15551234567',
      name: 'Bob Johnson',
      optedOut: false,
    },
    status: 'OPEN',
    assignmentStatus: 'ASSIGNED',
    unreadCount: 0,
    conversationWindowUntil: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const expiredConversation: Conversation = {
    ...activeConversation,
    _id: 'conv_expired_1',
    conversationWindowUntil: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ==========================================================================
  // SECTION 1: MESSAGE COMPOSER MEDIA SELECTION, PREVIEWS & VALIDATION
  // ==========================================================================

  describe('MessageComposer: Media Selection & Previews', () => {
    it('renders the attachment button and accepts file selection', async () => {
      const onSendMedia = vi.fn().mockResolvedValue(undefined);

      render(
        <MessageComposer
          conversation={activeConversation}
          onSendMessage={vi.fn()}
          onSendMedia={onSendMedia}
          isOptedOut={false}
        />
      );

      const attachBtn = screen.getByTestId('composer-attach-btn');
      expect(attachBtn).toBeInTheDocument();
      expect(attachBtn).not.toBeDisabled();

      const fileInput = screen.getByTestId('composer-file-input') as HTMLInputElement;
      expect(fileInput).toBeInTheDocument();

      const testFile = new File(['mock image content'], 'invoice.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [testFile] } });

      await waitFor(() => {
        expect(screen.getByText('invoice.png')).toBeInTheDocument();
        expect(screen.getByText(/IMAGE/i)).toBeInTheDocument();
      });

      // Remove button exists
      const removeBtn = screen.getByTestId('remove-attachment-btn');
      expect(removeBtn).toBeInTheDocument();

      // Click remove
      fireEvent.click(removeBtn);
      expect(screen.queryByText('invoice.png')).not.toBeInTheDocument();
    });

    it('rejects unsupported file formats client-side', async () => {
      render(
        <MessageComposer
          conversation={activeConversation}
          onSendMessage={vi.fn()}
          isOptedOut={false}
        />
      );

      const fileInput = screen.getByTestId('composer-file-input') as HTMLInputElement;
      const exeFile = new File(['dangerous binary'], 'malware.exe', { type: 'application/x-msdownload' });
      fireEvent.change(fileInput, { target: { files: [exeFile] } });

      await waitFor(() => {
        expect(screen.getByText(/prohibited for security reasons/i)).toBeInTheDocument();
      });
      expect(screen.queryByText('malware.exe')).not.toBeInTheDocument();
    });

    it('rejects files exceeding size limits client-side', async () => {
      render(
        <MessageComposer
          conversation={activeConversation}
          onSendMessage={vi.fn()}
          isOptedOut={false}
        />
      );

      const fileInput = screen.getByTestId('composer-file-input') as HTMLInputElement;
      // 6MB image (limit is 5MB)
      const oversizedImage = new File([new ArrayBuffer(6 * 1024 * 1024)], 'huge.jpg', { type: 'image/jpeg' });
      fireEvent.change(fileInput, { target: { files: [oversizedImage] } });

      await waitFor(() => {
        expect(screen.getByText(/exceeds maximum allowed limit of 5 MB/i)).toBeInTheDocument();
      });
      expect(screen.queryByText('huge.jpg')).not.toBeInTheDocument();
    });

    it('disables caption input when audio file is attached (Meta WhatsApp restriction)', async () => {
      render(
        <MessageComposer
          conversation={activeConversation}
          onSendMessage={vi.fn()}
          isOptedOut={false}
        />
      );

      const fileInput = screen.getByTestId('composer-file-input') as HTMLInputElement;
      const audioFile = new File(['mock audio'], 'voice.mp3', { type: 'audio/mpeg' });
      fireEvent.change(fileInput, { target: { files: [audioFile] } });

      await waitFor(() => {
        expect(screen.getByText('voice.mp3')).toBeInTheDocument();
      });

      const captionInput = screen.getByPlaceholderText(/Audio attachments do not support captions/i);
      expect(captionInput).toBeDisabled();
    });

    it('disables attachment picker when conversation window is expired', () => {
      render(
        <MessageComposer
          conversation={expiredConversation}
          onSendMessage={vi.fn()}
          isOptedOut={false}
        />
      );

      // In expired window, template flow is active and ordinary media attachment is not offered
      expect(screen.queryByTestId('composer-attach-btn')).not.toBeInTheDocument();
      expect(screen.getByText(/24h Service Window Expired/i)).toBeInTheDocument();
    });

    it('disables composer completely when contact is opted out', () => {
      render(
        <MessageComposer
          conversation={activeConversation}
          onSendMessage={vi.fn()}
          isOptedOut={true}
        />
      );

      expect(screen.getByTestId('compliance-optout-banner')).toBeInTheDocument();
      expect(screen.getByText(/Recipient Opted Out/i)).toBeInTheDocument();
      expect(screen.getByTestId('composer-attach-btn')).toBeDisabled();
      expect(screen.getByTestId('composer-textarea')).toBeDisabled();
    });

    it('submits media attachment with caption, shows loading state, and resets composer on success', async () => {
      let resolveSend: () => void = () => {};
      const sendPromise = new Promise<void>((res) => {
        resolveSend = res;
      });
      const onSendMedia = vi.fn().mockReturnValue(sendPromise);

      render(
        <MessageComposer
          conversation={activeConversation}
          onSendMessage={vi.fn()}
          onSendMedia={onSendMedia}
          isOptedOut={false}
        />
      );

      const fileInput = screen.getByTestId('composer-file-input') as HTMLInputElement;
      const docFile = new File(['pdf doc'], 'specs.pdf', { type: 'application/pdf' });
      fireEvent.change(fileInput, { target: { files: [docFile] } });

      await waitFor(() => {
        expect(screen.getByText('specs.pdf')).toBeInTheDocument();
      });

      const captionInput = screen.getByPlaceholderText(/Add a caption for this media/i);
      fireEvent.change(captionInput, { target: { value: 'Here is the specifications PDF' } });

      const sendBtn = screen.getByTestId('composer-send-btn');
      fireEvent.click(sendBtn);

      expect(onSendMedia).toHaveBeenCalledTimes(1);
      const passedFormData = onSendMedia.mock.calls[0][0] as FormData;
      expect(passedFormData.get('caption')).toBe('Here is the specifications PDF');
      expect(passedFormData.get('type')).toBe('DOCUMENT');

      // Check loading state: button disabled
      expect(sendBtn).toBeDisabled();

      // Resolve send
      resolveSend();
      await waitFor(() => {
        expect(screen.queryByText('specs.pdf')).not.toBeInTheDocument();
      });
    });
  });

  // ==========================================================================
  // SECTION 2: CONTEXTUAL MESSAGE RENDERING (MessageBubble)
  // ==========================================================================

  describe('MessageBubble: Contextual Media Rendering', () => {
    it('renders image message with thumbnail and caption', () => {
      const imgMsg: Message = {
        _id: 'msg_img_1',
        tenantId: 'tenant_1',
        conversationId: 'conv_open_1',
        direction: 'INBOUND',
        type: 'IMAGE',
        body: 'Receipt for order #1234',
        mediaUrl: '/api/inbox/conversations/conv_open_1/messages/msg_img_1/media',
        caption: 'Receipt for order #1234',
        media: {
          mimeType: 'image/jpeg',
          filename: 'receipt.jpg',
        },
        status: 'RECEIVED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const { container } = render(<MessageBubble message={imgMsg} />);

      const img = container.querySelector('img.message-image');
      expect(img).toBeInTheDocument();
      expect(img).toHaveAttribute('src', '/api/inbox/conversations/conv_open_1/messages/msg_img_1/media');
      expect(screen.getByText('Receipt for order #1234')).toBeInTheDocument();
    });

    it('renders video message with video controls and no autoplay', () => {
      const vidMsg: Message = {
        _id: 'msg_vid_1',
        tenantId: 'tenant_1',
        conversationId: 'conv_open_1',
        direction: 'OUTBOUND',
        type: 'VIDEO',
        body: 'Product showcase video',
        mediaUrl: '/api/inbox/conversations/conv_open_1/messages/msg_vid_1/media',
        caption: 'Product showcase video',
        media: {
          mimeType: 'video/mp4',
          filename: 'showcase.mp4',
        },
        status: 'DELIVERED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const { container } = render(<MessageBubble message={vidMsg} />);

      const video = container.querySelector('video.message-video');
      expect(video).toBeInTheDocument();
      expect(video).toHaveAttribute('controls');
      expect(video).not.toHaveAttribute('autoplay');
      expect(screen.getByText('Product showcase video')).toBeInTheDocument();
    });

    it('renders audio message with audio controls and no autoplay', () => {
      const audioMsg: Message = {
        _id: 'msg_audio_1',
        tenantId: 'tenant_1',
        conversationId: 'conv_open_1',
        direction: 'INBOUND',
        type: 'AUDIO',
        body: '',
        mediaUrl: '/api/inbox/conversations/conv_open_1/messages/msg_audio_1/media',
        media: {
          mimeType: 'audio/mpeg',
          filename: 'voice_note.mp3',
        },
        status: 'RECEIVED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const { container } = render(<MessageBubble message={audioMsg} />);

      const audio = container.querySelector('audio.message-audio');
      expect(audio).toBeInTheDocument();
      expect(audio).toHaveAttribute('controls');
      expect(audio).not.toHaveAttribute('autoplay');
    });

    it('renders document message card with filename and download action', () => {
      const docMsg: Message = {
        _id: 'msg_doc_1',
        tenantId: 'tenant_1',
        conversationId: 'conv_open_1',
        direction: 'INBOUND',
        type: 'DOCUMENT',
        body: 'Please review and sign',
        mediaUrl: '/api/inbox/conversations/conv_open_1/messages/msg_doc_1/media',
        caption: 'Please review and sign',
        media: {
          mimeType: 'application/pdf',
          filename: 'agreement.pdf',
        },
        status: 'RECEIVED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      render(<MessageBubble message={docMsg} />);

      expect(screen.getByText('agreement.pdf')).toBeInTheDocument();
      expect(screen.getByText('PDF')).toBeInTheDocument();
      expect(screen.getByText('Please review and sign')).toBeInTheDocument();

      const downloadLink = screen.getByRole('link', { name: /agreement\.pdf/i });
      expect(downloadLink).toHaveAttribute('href', '/api/inbox/conversations/conv_open_1/messages/msg_doc_1/media');
      expect(downloadLink).toHaveAttribute('download', 'agreement.pdf');
    });

    it('renders unavailable media placeholder when mediaUrl and media metadata are missing', () => {
      const brokenMsg: Message = {
        _id: 'msg_broken_1',
        tenantId: 'tenant_1',
        conversationId: 'conv_open_1',
        direction: 'INBOUND',
        type: 'IMAGE',
        body: '',
        // No mediaUrl and no media.mediaId
        status: 'RECEIVED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      render(<MessageBubble message={brokenMsg} />);

      expect(screen.getByTestId('media-unavailable-fallback')).toBeInTheDocument();
      expect(screen.getByText(/Media attachment unavailable/i)).toBeInTheDocument();
    });
  });
});
