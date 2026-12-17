import { useStore } from '../store';
import { AdminModal } from './modals/AdminModal';
import { ConfirmModal, Lightbox, QuickSwitch } from './modals/MiscModals';
import {
  BrowseRoomsModal,
  CreateRoomModal,
  ForwardModal,
  InviteModal,
  RoomSettingsModal,
  StartChatModal,
} from './modals/RoomModals';
import { RecoveryKeyModal } from './modals/SecurityModals';
import { CreatePollModal } from './Poll';
import { ProfileModal, SettingsModal } from './modals/UserModals';

export function Modals() {
  const modal = useStore((s) => s.modal);
  if (!modal) return null;
  switch (modal.kind) {
    case 'createRoom':
      return <CreateRoomModal voice={modal.voice} />;
    case 'browseRooms':
      return <BrowseRoomsModal />;
    case 'startChat':
      return <StartChatModal />;
    case 'settings':
      return <SettingsModal tab={modal.tab} />;
    case 'admin':
      return <AdminModal tab={modal.tab} />;
    case 'roomSettings':
      return <RoomSettingsModal key={modal.roomId} roomId={modal.roomId} />;
    case 'invite':
      return <InviteModal roomId={modal.roomId} />;
    case 'forward':
      return <ForwardModal roomId={modal.roomId} eventId={modal.eventId} />;
    case 'profile':
      return <ProfileModal key={modal.userId} userId={modal.userId} roomId={modal.roomId} />;
    case 'confirm':
      return <ConfirmModal options={modal.options} />;
    case 'lightbox':
      return <Lightbox src={modal.src} name={modal.name} />;
    case 'recoveryKey':
      return <RecoveryKeyModal mode={modal.mode} />;
    case 'quickSwitch':
      return <QuickSwitch />;
    case 'createPoll':
      return <CreatePollModal roomId={modal.roomId} />;
  }
}
