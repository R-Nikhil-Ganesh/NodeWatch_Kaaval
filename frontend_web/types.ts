
export enum UserRole {
  ADMIN = 'ADMIN',
  POLICE = 'POLICE',
  FORENSICS = 'FORENSICS',
  LEGAL = 'LEGAL'
}

export enum CaseStatus {
  OPEN = 'OPEN',
  UNDER_INVESTIGATION = 'UNDER_INVESTIGATION',
  // Investigation sub-states used by the police portal. They sit between
  // UNDER_INVESTIGATION and SUBMITTED_TO_COURT in the case lifecycle.
  AWAITING_FORENSICS = 'AWAITING_FORENSICS',
  CHARGE_SHEET_PREPARATION = 'CHARGE_SHEET_PREPARATION',
  SUBMITTED_TO_COURT = 'SUBMITTED_TO_COURT',
  CLOSED = 'CLOSED',
  FROZEN = 'FROZEN'
}

export enum EvidenceType {
  IMAGE = 'IMAGE',
  VIDEO = 'VIDEO',
  AUDIO = 'AUDIO',
  PDF = 'PDF',
  WORD = 'WORD',
  PHYSICAL = 'PHYSICAL',
  DISK_IMAGE = 'DISK_IMAGE'
}

export enum IntegrityStatus {
  VERIFIED = 'VERIFIED',
  COMPROMISED = 'COMPROMISED',
  NOT_CHECKED = 'NOT_CHECKED',
  PENDING = 'PENDING'
}

export enum EvidenceClassification {
  PRIMARY = 'PRIMARY',
  SECONDARY = 'SECONDARY'
}

export interface User {
  id: string;
  username: string;
  password?: string; 
  email: string;
  name: string;
  role: UserRole;
  designation: string; // Added designation
  profileImage?: string; // Added profile image
  badgeNumber?: string;
}

export interface AccessLog {
  id: string;
  evidenceId?: string;
  caseId?: string;
  accessedBy: string; // User ID
  role: UserRole;
  action: 'VIEW' | 'DOWNLOAD' | 'VERIFY' | 'UPLOAD' | 'TRANSFER' | 'APPROVE' | 'FREEZE' | 'CREATE_CASE' | 'LOGIN' | 'LOGOUT' | 'UPDATE_USER' | 'COMPROMISED' | 'VISIBILITY_UPDATE' | 'CREATE_DOC' | 'TRANSFER_CUSTODY' | 'ISSUE_CERT' | 'REASSIGN_CASE';
  timestamp: string;
  details?: string;
  ipAddress?: string;
}

export interface EvidenceVisibility {
  isRestricted: boolean;
  allowedRoles: UserRole[];
  allowedDesignations: string[];
  allowedUserIds: string[];
}

/** Why evidence is PRIMARY or SECONDARY, as explained by the backend. */
export interface ClassificationReason {
  classification: 'PRIMARY' | 'SECONDARY';
  hasSourceHash: boolean;
  hasLiftingVideo: boolean;
  hasSection63: boolean;
  missing: ('SOURCE_HASH' | 'LIFTING_VIDEO')[];
  summary: string;
}

export interface Evidence {
  evidenceId: string;
  caseId: string;
  name?: string;
  type: EvidenceType;
  fileName: string;
  mimeType?: string;
  fileSizeBytes?: number;
  fileUrl?: string;
  uploadedBy: string; // User ID
  role: UserRole;
  timestamp: string;
  uploadedAt?: string;
  location: string;
  fileHash: string; // System generated hash on upload
  metadataHash: string;
  custodian: string; // Current holder (User ID or Dept)
  currentCustodianName?: string;
  ownerMsp?: string;
  transferTargetMsp?: string;
  integrityStatus: IntegrityStatus;
  lastVerifiedAt?: string;
  approvedForLegal: boolean;
  visibility: EvidenceVisibility;
  notes?: string;
  linkedEvidenceIds?: string[]; // For pinboard connections
  
  // BSA / Section 63 & Blockchain Fields
  classification: EvidenceClassification;
  riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  sourceHash?: string; // Hash taken at scene
  liftingVideo?: string; // URL/Ref to video of lifting
  liftingVideoHash?: string; // Hash of the lifting video
  liftingVideoUrl?: string; // Presigned link to watch the lifting video
  classificationReason?: ClassificationReason;
  section63Certificate?: string; // URL/Ref to certificate issued by forensics
  section63CertId?: string;
  blockchainTxId?: string;
  onChainStatus?: string;
  collectedTimestamp?: string;
}

export interface LegalDocument {
  docId: string;
  caseId: string;
  title: string;
  type: 'FIR' | 'WARRANT' | 'COURT_ORDER' | 'CHARGE_SHEET';
  description?: string; // Added for content/details
  uploadedBy: string;
  timestamp: string;
  linkedEvidenceIds: string[];
}

export interface Case {
  caseId: string;
  title: string;
  description: string;
  status: CaseStatus;
  currentCustodian: string; // Added to track who has physical/legal custody of the case file
  createdBy: string; // User ID
  createdAt: string;
  assignedToForensics?: string; // User ID
  priority?: boolean; // Admin-flagged highest-priority case (see utils/casePriority.ts)
  firNumber?: string; // Human case reference, e.g. "142/2026" (display only)
  policeStation?: string;
  district?: string;
}

// TN Specific Ranks for Dropdowns
export const DESIGNATIONS = {
  [UserRole.POLICE]: [
    'Director General of Police (DGP)',
    'Addl. Director General (ADGP)',
    'Inspector General (IGP)',
    'Superintendent of Police (SP)',
    'Dy. Superintendent (DSP)',
    'Inspector of Police',
    'Sub-Inspector (SI)',
    'Head Constable',
    'Grade I Constable'
  ],
  [UserRole.FORENSICS]: [
    'Director',
    'Joint Director',
    'Deputy Director',
    'Assistant Director',
    'Senior Scientific Officer',
    'Junior Scientific Officer',
    'Scientific Assistant'
  ],
  [UserRole.LEGAL]: [
    'High Court Judge',
    'District Judge',
    'Public Prosecutor',
    'Addl. Public Prosecutor',
    'Defense Counsel',
    'Registrar'
  ],
  [UserRole.ADMIN]: [
    'System Administrator',
    'IT Director',
    'Database Manager'
  ]
};
