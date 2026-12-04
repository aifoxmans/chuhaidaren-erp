import { Link, useParams } from 'react-router-dom';
import OptimizationWorkspace from '../OptimizationWorkspace';

export default function Optimize() {
  const { id = '' } = useParams<{ id: string }>();
  return <><Link className="workspace-back" to={'/products/' + id}>← 返回商品详情</Link><OptimizationWorkspace key={id} id={id} /></>;
}
