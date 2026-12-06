import logo from './assets/logo.png'
import { Icon } from './icons'

/** Header of the What's new and support modals: the app icon in a glass tile on Shifty blue. */
export function ModalHero({ onClose, className }: { onClose: () => void; className?: string }) {
  return (
    <div className={`modal-hero ${className ?? ''}`}>
      <div className="modal-hero-tile">
        <img src={logo} alt="Shifty" draggable={false} />
      </div>
      <button className="icon-btn modal-hero-close" title="Close" onClick={onClose}>
        <Icon name="close" size={16} />
      </button>
    </div>
  )
}
