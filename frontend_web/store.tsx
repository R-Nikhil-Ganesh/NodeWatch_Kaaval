
import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { Case, Evidence, AccessLog, User, UserRole, LegalDocument, CaseStatus, IntegrityStatus, EvidenceVisibility, EvidenceClassification } from './types';
import { INITIAL_CASES, INITIAL_EVIDENCE, INITIAL_LOGS, INITIAL_DOCUMENTS, MOCK_USERS } from './constants';

const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000';

interface AppState {
  isAuthenticated: boolean;
  currentUser: User | null;
  cases: Case[];
  evidence: Evidence[];
  logs: AccessLog[];
  documents: LegalDocument[];
  users: User[];
  login: (user: User) => void;
  logout: () => void;
  updateUser: (updatedUser: User) => void;
  addCase: (newCase: Case) => void;
  addEvidence: (newEvidence: Evidence) => void;
  uploadEvidenceFile: (params: {
    caseId: string;
    file: File;
    name?: string;
    type: string;
    location: string;
    notes?: string;
    classification?: EvidenceClassification;
    riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
    sourceHash?: string;
    liftingVideo?: File;
    linkedEvidenceIds?: string[];
    visibility?: EvidenceVisibility;
  }) => Promise<{ ok: boolean; message?: string }>;
  addLiftingVideo: (evidenceId: string, video: File) => Promise<{ ok: boolean; message?: string }>;
  addLog: (log: Omit<AccessLog, 'id' | 'timestamp'>) => void;
  addDocument: (doc: LegalDocument) => void;
  updateCaseStatus: (caseId: string, status: CaseStatus) => void;
  verifyEvidence: (evidenceId: string) => Promise<{ isMatch: boolean } | null>;
  setEvidenceIntegrityStatus: (evidenceId: string, status: IntegrityStatus) => void;
  approveEvidence: (evidenceId: string) => void;
  toggleIntegrityHack: (evidenceId: string) => void;
  updateEvidenceVisibility: (evidenceId: string, visibility: EvidenceVisibility) => void;
  transferCaseCustody: (caseId: string, newCustodianId: string, newCustodianRole: string, notes?: string, overrideReason?: string) => void;
  reassignCase: (caseId: string, updates: { assignedForensicsId?: string; currentCustodianId?: string }) => void;
  issueSection63Certificate: (evidenceId: string, certificateRef: string, certificateFile?: File) => void;
  refreshData: () => Promise<void>;
}

const StoreContext = createContext<AppState | undefined>(undefined);

const mapDbUserToUser = (u: any): User => ({
  id: u.user_id || u.id,
  username: u.username || u.email,
  email: u.email,
  name: u.name,
  role: (u.role || 'POLICE') as UserRole,
  designation: u.designation || '',
  badgeNumber: u.badge_number || u.badgeNumber || undefined,
  profileImage: u.profile_image_url || u.profileImage || undefined,
});

const mapDbCaseToCase = (row: any): Case => {
  const rawStatus = (row.status || 'OPEN').toString().toUpperCase().replace(/\s+/g, '_');
  return {
    caseId: row.case_id || row.caseId,
    title: row.title,
    description: row.description || '',
    status: (Object.values(CaseStatus).includes(rawStatus as CaseStatus) ? rawStatus : CaseStatus.OPEN) as CaseStatus,
    currentCustodian: row.custodian_name || row.current_custodian_name || row.current_custodian_id || row.currentCustodian || 'Unassigned',
    createdBy: row.created_by_name || row.created_by_user_id || row.createdBy || 'Unknown',
    createdAt: row.created_at || row.createdAt || new Date().toISOString(),
    assignedToForensics: row.forensics_name || row.assigned_forensics_id || row.assignedToForensics || undefined,
    priority: row.is_priority ?? row.priority ?? false,
    firNumber: row.fir_number || row.firNumber || undefined,
    policeStation: row.police_station || row.policeStation || undefined,
    district: row.district || undefined,
  };
};

const mapDbEvidenceToEvidence = (row: any): Evidence => ({
  evidenceId: row.evidence_id || row.evidenceId || row.id,
  caseId: row.case_id || row.caseId,
  name: row.name || row.file_name || row.fileName || 'Evidence Item',
  type: row.type || 'IMAGE',
  fileName: row.file_name || row.fileName || row.name || 'evidence.jpg',
  mimeType: row.mime_type || row.mimeType || undefined,
  fileSizeBytes: row.file_size_bytes ? Number(row.file_size_bytes) : undefined,
  uploadedBy: row.uploaded_by_name || row.uploaded_by || row.uploadedBy || 'Unknown',
  role: row.uploaded_by_role || 'POLICE',
  timestamp: row.created_at || row.timestamp || new Date().toISOString(),
  uploadedAt: row.created_at || row.uploadedAt || new Date().toISOString(),
  location: row.collected_location || row.location || 'Crime Scene',
  fileHash: row.file_hash || row.fileHash || row.hash || '',
  metadataHash: row.metadata_hash || row.metadataHash || '',
  custodian: row.custodian_display_name || row.current_custodian_name || row.current_custodian_id || row.custodian || 'Unassigned',
  currentCustodianName: row.current_custodian_name || row.custodian_display_name || undefined,
  ownerMsp: row.owner_msp || row.ownerMsp || 'PoliceMSP',
  transferTargetMsp: row.transfer_target_msp || row.transferTargetMsp || undefined,
  integrityStatus: (row.integrity_status || row.integrityStatus || 'UNVERIFIED') as IntegrityStatus,
  lastVerifiedAt: row.last_verified_at || row.lastVerifiedAt || undefined,
  approvedForLegal: row.approved_for_legal || row.approvedForLegal || false,
  classification: (row.classification || 'SECONDARY') as EvidenceClassification,
  riskLevel: (row.risk_level || row.riskLevel || 'LOW') as 'LOW' | 'MEDIUM' | 'HIGH',
  sourceHash: row.source_hash || row.sourceHash || undefined,
  liftingVideo: row.lifting_video_url || row.liftingVideo || undefined,
  liftingVideoHash: row.lifting_video_hash || row.liftingVideoHash || undefined,
  liftingVideoUrl: row.liftingVideoUri || undefined,
  classificationReason: row.classificationReason || undefined,
  section63Certificate: row.section63Certificate || row.section63_cert_ref || undefined,
  section63CertId: row.section63_cert_id || row.section63CertId || undefined,
  fileUrl: row.uri || row.file_url || row.fileUrl || undefined,
  blockchainTxId: row.blockchain_tx_id || row.blockchainTxId || undefined,
  onChainStatus: row.on_chain_status || row.onChainStatus || 'PENDING',
  collectedTimestamp: row.collected_timestamp || row.collectedTimestamp || undefined,
  linkedEvidenceIds: row.linked_evidence_ids 
    ? (Array.isArray(row.linked_evidence_ids) ? row.linked_evidence_ids : (() => { try { return JSON.parse(row.linked_evidence_ids); } catch { return []; } })())
    : [],
  visibility: row.visibility || {
    isRestricted: row.is_restricted || false,
    allowedRoles: row.allowed_roles || [],
    allowedDesignations: row.allowed_designations || [],
    allowedUserIds: row.allowed_user_ids || [],
  },
  notes: row.notes || undefined,
});

const mapDbDocumentToDocument = (row: any): LegalDocument => ({
  docId: row.document_id || row.docId || row.id || '',
  caseId: row.case_id || row.caseId,
  title: row.title,
  type: row.type,
  description: row.description || '',
  uploadedBy: row.uploaded_by_name || row.uploaded_by || 'Unknown',
  timestamp: row.created_at || row.timestamp || new Date().toISOString(),
  linkedEvidenceIds: row.linked_evidence_ids || [],
});

const mapDbLogToLog = (row: any): AccessLog => ({
  id: row.log_id || row.id,
  caseId: row.case_id || row.caseId,
  evidenceId: row.evidence_id || row.evidenceId,
  accessedBy: row.user_name || row.joined_user_name || row.user_id || row.accessedBy || 'Unknown',
  role: row.user_role || row.role || 'POLICE',
  timestamp: row.timestamp || new Date().toISOString(),
  action: row.action,
  details: row.detail_title || row.details || row.action,
  ipAddress: row.ip_address || row.source || '127.0.0.1',
});

export const StoreProvider = ({ children }: { children?: ReactNode }) => {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    return !!localStorage.getItem('kaaval_user');
  });
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    try {
      const saved = localStorage.getItem('kaaval_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [cases, setCases] = useState<Case[]>(INITIAL_CASES);
  const [evidence, setEvidence] = useState<Evidence[]>(INITIAL_EVIDENCE);
  const [logs, setLogs] = useState<AccessLog[]>(INITIAL_LOGS);
  const [documents, setDocuments] = useState<LegalDocument[]>(INITIAL_DOCUMENTS);
  const [users, setUsers] = useState<User[]>(MOCK_USERS);

  const loadData = async () => {
    try {
      const [usersRes, casesRes, evidenceRes, docsRes, logsRes] = await Promise.allSettled([
        fetch(`${API_BASE}/api/users`),
        fetch(`${API_BASE}/api/cases`),
        fetch(`${API_BASE}/api/evidence`),
        fetch(`${API_BASE}/api/documents`),
        fetch(`${API_BASE}/api/logs`),
      ]);

      if (usersRes.status === 'fulfilled' && usersRes.value.ok) {
        const payload = await usersRes.value.json();
        if (Array.isArray(payload)) {
          setUsers(payload.map(mapDbUserToUser));
        }
      }

      if (casesRes.status === 'fulfilled' && casesRes.value.ok) {
        const payload = await casesRes.value.json();
        if (Array.isArray(payload)) {
          setCases(payload.map(mapDbCaseToCase));
        }
      }

      if (evidenceRes.status === 'fulfilled' && evidenceRes.value.ok) {
        const payload = await evidenceRes.value.json();
        if (Array.isArray(payload)) {
          setEvidence(payload.map(mapDbEvidenceToEvidence));
        }
      }

      if (docsRes.status === 'fulfilled' && docsRes.value.ok) {
        const payload = await docsRes.value.json();
        if (Array.isArray(payload)) {
          setDocuments(payload.map(mapDbDocumentToDocument));
        }
      }

      if (logsRes.status === 'fulfilled' && logsRes.value.ok) {
        const payload = await logsRes.value.json();
        if (Array.isArray(payload)) {
          setLogs(payload.map(mapDbLogToLog));
        }
      }
    } catch (error) {
      console.error('Failed to load data from unified backend', error);
    }
  };

  useEffect(() => {
    // Load initial state once on mount
    loadData();
  }, []);

  const addLog = (logData: Omit<AccessLog, 'id' | 'timestamp'>) => {
    const newLog: AccessLog = {
      ...logData,
      id: `log_${Date.now()}`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);

    // Persist audit log to PostgreSQL backend
    fetch(`${API_BASE}/api/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        caseId: logData.caseId,
        evidenceId: logData.evidenceId,
        action: logData.action,
        accessedBy: logData.accessedBy,
        role: logData.role,
        details: logData.details,
        result: 'SUCCESS',
      }),
    }).catch(err => {
      console.error('Failed to persist audit log to backend', err);
    });
  };

  const login = (user: User) => {
    setCurrentUser(user);
    setIsAuthenticated(true);
    localStorage.setItem('kaaval_user', JSON.stringify(user));
    
    // Refresh authoritative state and logs from backend
    loadData();
  };

  const logout = () => {
    if (currentUser) {
        fetch(`${API_BASE}/api/auth/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: currentUser.id }),
        }).catch(() => {});
    }
    
    localStorage.removeItem('kaaval_user');
    // Also clear the embedded Legal app's session, seeded by bootstrapLegalSession
    // on login, so a stale session can't linger across a different user logging in.
    localStorage.removeItem('cms_session_user');
    localStorage.removeItem('cms_session_token');
    setCurrentUser(null);
    setIsAuthenticated(false);
  };

  const updateUser = (updatedUser: User) => {
    setUsers(prev => prev.map(u => u.id === updatedUser.id ? updatedUser : u));
    if (currentUser && currentUser.id === updatedUser.id) {
        setCurrentUser(updatedUser);
    }

    fetch(`${API_BASE}/api/users/${updatedUser.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...updatedUser,
        actorId: currentUser?.id,
        actorRole: currentUser?.role
      })
    }).then(() => loadData()).catch((error) => {
      console.error('Failed to update user', error);
    });
  };

  const addCase = (newCase: Case) => {
    const rawStatus = (newCase.status || 'OPEN').toString().toUpperCase().replace(/\s+/g, '_');
    const normalizedStatus = (Object.values(CaseStatus).includes(rawStatus as CaseStatus) ? rawStatus : CaseStatus.OPEN) as CaseStatus;
    const caseToSave = { ...newCase, status: normalizedStatus };

    setCases(prev => [caseToSave, ...prev]);

    fetch(`${API_BASE}/api/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        caseId: caseToSave.caseId,
        title: caseToSave.title,
        description: caseToSave.description,
        status: normalizedStatus,
        currentCustodian: caseToSave.currentCustodian,
        createdBy: caseToSave.createdBy || currentUser?.id,
        assignedToForensics: caseToSave.assignedToForensics,
        priority: !!caseToSave.priority,
        actorId: currentUser?.id,
        actorRole: currentUser?.role,
      }),
    }).then(async (res) => {
      if (res.ok) {
        const saved = await res.json();
        setCases(prev => prev.map(c => c.caseId === newCase.caseId ? mapDbCaseToCase(saved) : c));
        loadData();
      }
    }).catch(err => {
      console.error('Failed to create case in unified backend', err);
    });
  };

  const addEvidence = (newEvidence: Evidence) => {
    // Determine classification based on presence of sourceHash and liftingVideo
    const classification = (newEvidence.sourceHash && newEvidence.liftingVideo) 
        ? EvidenceClassification.PRIMARY 
        : (newEvidence.classification || EvidenceClassification.SECONDARY);
    
    const processedEvidence: Evidence = { 
      ...newEvidence, 
      classification,
      riskLevel: newEvidence.riskLevel || 'LOW',
      integrityStatus: newEvidence.integrityStatus || IntegrityStatus.NOT_CHECKED,
      onChainStatus: newEvidence.onChainStatus || 'BLOCKCHAIN_PENDING',
      ownerMsp: newEvidence.ownerMsp || 'PoliceMSP',
      custodian: newEvidence.custodian || currentUser?.name || currentUser?.id || 'Unassigned',
      currentCustodianName: newEvidence.currentCustodianName || currentUser?.name || 'Unassigned',
      uploadedBy: newEvidence.uploadedBy || currentUser?.name || currentUser?.id || 'Unknown',
      role: newEvidence.role || currentUser?.role || UserRole.POLICE,
    };

    setEvidence(prev => [processedEvidence, ...prev]);

    fetch(`${API_BASE}/api/evidence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        evidenceId: newEvidence.evidenceId,
        caseId: newEvidence.caseId,
        name: newEvidence.name || newEvidence.fileName,
        fileName: newEvidence.fileName,
        type: newEvidence.type,
        mimeType: newEvidence.mimeType,
        fileSizeBytes: newEvidence.fileSizeBytes,
        fileUrl: newEvidence.fileUrl,
        fileHash: newEvidence.fileHash,
        metadataHash: newEvidence.metadataHash,
        sourceHash: newEvidence.sourceHash || newEvidence.fileHash,
        liftingVideo: newEvidence.liftingVideo,
        liftingVideoHash: newEvidence.liftingVideoHash,
        classification,
        riskLevel: processedEvidence.riskLevel,
        integrityStatus: processedEvidence.integrityStatus,
        location: newEvidence.location,
        timestamp: newEvidence.timestamp,
        notes: newEvidence.notes,
        linkedEvidenceIds: newEvidence.linkedEvidenceIds || [],
        visibility: newEvidence.visibility,
        custodian: currentUser?.id,
        currentCustodianName: currentUser?.name,
        uploadedBy: currentUser?.id,
        role: currentUser?.role,
        actorId: currentUser?.id,
        actorRole: currentUser?.role,
      }),
    }).then(async (res) => {
      if (res.ok) {
        const saved = await res.json();
        setEvidence(prev => prev.map(e => e.evidenceId === newEvidence.evidenceId ? mapDbEvidenceToEvidence(saved) : e));
        loadData();
      }
    }).catch(err => console.error('Failed to save evidence to unified backend', err));
  };

  // Uploads the real file bytes to the backend (which stores them in MinIO)
  // instead of computing a hash client-side and posting a browser-only
  // blob: URL as `fileUrl` — that string never resolved to anything once the
  // tab closed, so the "evidence" had no actual file behind it.
  const uploadEvidenceFile: AppState['uploadEvidenceFile'] = async (params) => {
    const form = new FormData();
    form.append('file', params.file);
    form.append('caseId', params.caseId);
    form.append('type', params.type);
    form.append('location', params.location);
    if (params.name) form.append('name', params.name);
    if (params.notes) form.append('notes', params.notes);
    if (params.classification) form.append('classification', params.classification);
    if (params.riskLevel) form.append('riskLevel', params.riskLevel);
    if (params.sourceHash) form.append('sourceHash', params.sourceHash);
    if (params.liftingVideo) form.append('liftingVideo', params.liftingVideo);
    form.append('linkedEvidenceIds', JSON.stringify(params.linkedEvidenceIds || []));
    if (params.visibility) form.append('visibility', JSON.stringify(params.visibility));
    if (currentUser?.id) form.append('actorId', currentUser.id);
    if (currentUser?.role) form.append('actorRole', currentUser.role);

    try {
      const res = await fetch(`${API_BASE}/api/evidence/upload`, { method: 'POST', body: form });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return { ok: false, message: body.message || `Upload failed (${res.status})` };
      }
      const saved = await res.json();
      setEvidence(prev => [mapDbEvidenceToEvidence(saved), ...prev]);
      loadData();
      return { ok: true };
    } catch (err: any) {
      return { ok: false, message: err?.message || 'Unable to reach the upload service.' };
    }
  };

  // Forensics-only: attaches the lifting video to existing evidence (making it PRIMARY when
  // a source hash is on record). Sends the login JWT so the server can enforce the role.
  const addLiftingVideo: AppState['addLiftingVideo'] = async (evidenceId, video) => {
    const form = new FormData();
    form.append('liftingVideo', video);
    try {
      const token = localStorage.getItem('kaaval_web_token');
      const res = await fetch(`${API_BASE}/api/evidence/${encodeURIComponent(evidenceId)}/lifting-video`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: body.message || `Upload failed (${res.status})` };
      const m = mapDbEvidenceToEvidence(body);
      setEvidence(prev => prev.map(e => e.evidenceId === evidenceId ? {
        ...e,
        classification: m.classification,
        liftingVideo: m.liftingVideo,
        liftingVideoHash: m.liftingVideoHash,
        liftingVideoUrl: m.liftingVideoUrl,
        classificationReason: m.classificationReason,
      } : e));
      loadData();
      return { ok: true };
    } catch (err: any) {
      return { ok: false, message: err?.message || 'Unable to reach the server.' };
    }
  };

  const addDocument = (doc: LegalDocument) => {
    setDocuments(prev => [doc, ...prev]);

    fetch(`${API_BASE}/api/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        caseId: doc.caseId,
        title: doc.title,
        type: doc.type,
        description: doc.description,
        uploadedBy: currentUser?.id,
        linkedEvidenceIds: doc.linkedEvidenceIds,
        actorId: currentUser?.id,
        actorRole: currentUser?.role,
      }),
    }).then(() => loadData()).catch(err => console.error('Failed to create document in unified backend', err));
  };

  const updateCaseStatus = (caseId: string, status: CaseStatus) => {
    const rawStatus = (status || 'OPEN').toString().toUpperCase().replace(/\s+/g, '_');
    const normalizedStatus = (Object.values(CaseStatus).includes(rawStatus as CaseStatus) ? rawStatus : CaseStatus.OPEN) as CaseStatus;

    setCases(prev => prev.map(c => c.caseId === caseId ? { ...c, status: normalizedStatus } : c));

    fetch(`${API_BASE}/api/cases/${caseId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: normalizedStatus,
        actorId: currentUser?.id,
        actorRole: currentUser?.role,
      }),
    }).then(() => loadData()).catch(err => {
      console.error('Failed to update case status in unified backend', err);
    });
  };

  // Returns the real server-computed outcome (or null on failure) so callers
  // that need to summarise multiple verifications — e.g. the Legal
  // dashboard's "verify all evidence for a case" — can await the actual
  // result instead of reading the pre-verification snapshot.
  const verifyEvidence = async (evidenceId: string): Promise<{ isMatch: boolean } | null> => {
    const target = evidence.find(e => e.evidenceId === evidenceId);
    const isCompromised = target?.integrityStatus === IntegrityStatus.COMPROMISED;
    const newStatus = isCompromised ? IntegrityStatus.COMPROMISED : IntegrityStatus.VERIFIED;

    setEvidence(prev => prev.map(e => e.evidenceId === evidenceId ? { ...e, integrityStatus: newStatus } : e));

    try {
      const res = await fetch(`${API_BASE}/api/forensics/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          evidenceId,
          verifiedHash: target?.fileHash,
          actorId: currentUser?.id,
          actorRole: currentUser?.role,
          notes: `Forensic verification performed by ${currentUser?.name || 'Analyst'}`,
        }),
      });
      if (!res.ok) return null;
      const body = await res.json();
      loadData();
      return { isMatch: !!body.isMatch };
    } catch (err) {
      console.error('Failed to submit forensic verification to unified backend', err);
      return null;
    }
  };

  // The VerificationModal talks straight to the /evidence/:id/verify endpoint
  // (it needs the full server response — hashes, ledger tx — not just a
  // pass/fail flag), so it never went through the store and the badge in
  // every list using `evidence` stayed stale until the next full reload.
  // This lets it patch the one row locally right after the server responds.
  const setEvidenceIntegrityStatus = (evidenceId: string, status: IntegrityStatus) => {
    setEvidence(prev => prev.map(e => e.evidenceId === evidenceId ? { ...e, integrityStatus: status } : e));
  };

  const approveEvidence = (evidenceId: string) => {
    const target = evidence.find(e => e.evidenceId === evidenceId);
    const canBeApproved = target?.classification === EvidenceClassification.PRIMARY || !!target?.section63Certificate;
    
    if (!canBeApproved) {
        alert("Cannot approve Secondary evidence without a Section 63 Certificate.");
        return;
    }

    setEvidence(prev => prev.map(e => e.evidenceId === evidenceId ? { ...e, approvedForLegal: true } : e));

    fetch(`${API_BASE}/api/evidence/${evidenceId}/approve`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actorId: currentUser?.id,
        actorRole: currentUser?.role,
      }),
    }).then(() => loadData()).catch(err => console.error('Failed to approve evidence in unified backend', err));
  };

  // Admin-only integrity toggle. Flagging COMPROMISED persists via the real
  // /api/forensics/flag endpoint (audit-logged, queued to the blockchain
  // outbox); restoring to VERIFIED re-runs the real hash comparison via
  // verifyEvidence rather than just asserting the value — the previous
  // implementation only flipped React state, so the change vanished on
  // refresh and never appeared in the audit trail.
  const toggleIntegrityHack = (evidenceId: string) => {
    const target = evidence.find(e => e.evidenceId === evidenceId);
    if (!target) return;

    if (target.integrityStatus === IntegrityStatus.COMPROMISED) {
      verifyEvidence(evidenceId);
      return;
    }

    setEvidence(prev => prev.map(e => e.evidenceId === evidenceId ? { ...e, integrityStatus: IntegrityStatus.COMPROMISED } : e));

    fetch(`${API_BASE}/api/forensics/flag`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        evidenceId,
        reason: `Manually flagged compromised by ${currentUser?.name || 'Admin'}`,
        actorId: currentUser?.id,
        actorRole: currentUser?.role,
      }),
    }).then(() => loadData()).catch(err => console.error('Failed to flag evidence in unified backend', err));
  };

  const updateEvidenceVisibility = (evidenceId: string, visibility: EvidenceVisibility) => {
    setEvidence(prev => prev.map(e => {
        if (e.evidenceId === evidenceId) {
            return { ...e, visibility };
        }
        return e;
    }));

    fetch(`${API_BASE}/api/evidence/${evidenceId}/visibility`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visibility,
        actorId: currentUser?.id,
        actorRole: currentUser?.role,
      }),
    }).then(() => loadData()).catch(err => console.error('Failed to update visibility in unified backend', err));
  };

  const transferCaseCustody = (caseId: string, newCustodianId: string, newCustodianRole: string, notes?: string, overrideReason?: string) => {
      // Find user name if possible
      const targetUser = users.find(u => u.id === newCustodianId);
      const custodianName = targetUser ? targetUser.name : newCustodianId;

      setCases(prev => prev.map(c => {
          if (c.caseId === caseId) {
              return { ...c, currentCustodian: custodianName };
          }
          return c;
      }));

      fetch(`${API_BASE}/api/cases/${caseId}/transfer-custody`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newCustodianId,
          newCustodianRole,
          notes,
          overrideReason,
          actorId: currentUser?.id,
          actorRole: currentUser?.role,
        }),
      }).then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          alert(body.message || 'Failed to transfer case custody');
        }
        loadData();
      }).catch(err => {
        console.error('Failed to transfer case custody in unified backend', err);
      });
  };

  const reassignCase = (caseId: string, updates: { assignedForensicsId?: string; currentCustodianId?: string }) => {
      fetch(`${API_BASE}/api/cases/${caseId}/assignment`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assigned_forensics_id: updates.assignedForensicsId,
          current_custodian_id: updates.currentCustodianId,
          actorId: currentUser?.id,
          actorRole: currentUser?.role,
        }),
      }).then(async (res) => {
        if (res.ok) {
          loadData();
        } else {
          const body = await res.json().catch(() => ({}));
          alert(body.message || 'Failed to update case assignment');
        }
      }).catch(err => {
        console.error('Failed to reassign case in unified backend', err);
      });
  };

  const issueSection63Certificate = (evidenceId: string, certificateRef: string, certificateFile?: File) => {
      setEvidence(prev => prev.map(e => {
          if (e.evidenceId === evidenceId) {
              return { ...e, section63Certificate: certificateRef };
          }
          return e;
      }));

      // The actual certificate PDF is uploaded as multipart — sending only
      // the reference string (as this used to) discarded the real document
      // the analyst picked and stored a fabricated filename instead.
      const form = new FormData();
      form.append('certificateRef', certificateRef);
      if (currentUser?.id) form.append('actorId', currentUser.id);
      if (currentUser?.role) form.append('actorRole', currentUser.role);
      if (certificateFile) form.append('certificateFile', certificateFile);

      fetch(`${API_BASE}/api/evidence/${evidenceId}/section63`, {
        method: 'POST',
        body: form,
      }).then(() => loadData()).catch(err => console.error('Failed to issue Section 63 Certificate in unified backend', err));
  };

  return (
    <StoreContext.Provider value={{
      isAuthenticated,
      currentUser,
      cases,
      evidence,
      logs,
      documents,
      users,
      login,
      logout,
      updateUser,
      addCase,
      addEvidence,
      uploadEvidenceFile,
      addLiftingVideo,
      addLog,
      addDocument,
      updateCaseStatus,
      verifyEvidence,
      setEvidenceIntegrityStatus,
      approveEvidence,
      toggleIntegrityHack,
      updateEvidenceVisibility,
      transferCaseCustody,
      reassignCase,
      issueSection63Certificate,
      refreshData: loadData
    }}>
      {children}
    </StoreContext.Provider>
  );
};

export const useStore = () => {
  const context = useContext(StoreContext);
  if (!context) throw new Error("useStore must be used within StoreProvider");
  return context;
};
