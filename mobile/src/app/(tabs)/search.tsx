import { useRouter } from 'expo-router';
import { PhoneShell } from '../../../App';

export default function SearchRoute() {
  const router = useRouter();
  return <PhoneShell tab="search" onNavigate={(tab) => router.replace(`/(tabs)/${tab === 'home' ? '' : tab}`)} onOpenPlayer={() => router.push('/player')} />;
}
