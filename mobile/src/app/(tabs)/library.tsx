import { useRouter } from 'expo-router';
import { PhoneShell } from '../../../App';

export default function LibraryRoute() {
  const router = useRouter();
  return <PhoneShell tab="library" onNavigate={(tab) => router.replace(`/(tabs)/${tab === 'home' ? '' : tab}`)} onOpenPlayer={() => router.push('/player')} />;
}
